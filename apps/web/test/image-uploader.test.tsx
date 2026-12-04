// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ImageUploader } from "../components/ImageUploader";

/**
 * Race-safety coverage for ImageUploader.
 *
 * The upload chain is three awaited hops (presign -> PUT -> complete) and the
 * delete chain is one DELETE. Every hop is driven by explicit deferred
 * promises so a test can leave an older operation in flight while a newer one
 * wins, then deliver the stale response late — exactly the races described in
 * the task:
 *   - 上传中再上传 (upload-while-uploading): only the newest run may apply state
 *   - 上传中删除   (delete-while-uploading): the cross-kind operation is ignored
 *   - 删除后迟到响应 (late response after delete): a stale run never resurrects
 *     a removed image
 * The node-environment suite in this file's siblings stays untouched; this
 * file opts into jsdom via the header above so the real React component and
 * its DOM controls are exercised.
 */

const OLD_URL = "/media/00000000-0000-4000-8000-000000000000";
const A_URL = "/media/11111111-1111-4111-8111-111111111111";
const B_URL = "/media/22222222-2222-4222-8222-222222222222";
const SAVED_URL = "/media/33333333-3333-4333-8333-333333333333";

const MEDIA_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const MEDIA_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const MEDIA_C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

const { refreshMock } = vi.hoisted(() => ({ refreshMock: vi.fn() }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: refreshMock }),
}));

interface MockResponse {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
}

function jsonResponse(body: unknown, status = 200): MockResponse {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function putResponse(): MockResponse {
  return { ok: true, status: 200, json: async () => ({}) };
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: Deferred<T>["resolve"];
  let reject!: Deferred<T>["reject"];
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface PendingCall {
  url: string;
  method: string;
  body?: string;
  deferred: Deferred<MockResponse>;
}

interface Harness {
  calls: PendingCall[];
  fetchMock: ReturnType<typeof vi.fn>;
  presignCalls: () => PendingCall[];
  putCalls: () => PendingCall[];
  completeCalls: () => PendingCall[];
  deleteCalls: () => PendingCall[];
  findCall: (predicate: (call: PendingCall) => boolean) => PendingCall | undefined;
}

function createHarness(): Harness {
  const calls: PendingCall[] = [];
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? "GET";
    const pending = deferred<MockResponse>();
    calls.push({
      url,
      method,
      body: typeof init?.body === "string" ? init.body : undefined,
      deferred: pending,
    });
    return pending.promise;
  });
  return {
    calls,
    fetchMock,
    presignCalls: () => calls.filter((c) => c.url === "/api/uploads" && c.method === "POST"),
    putCalls: () => calls.filter((c) => c.url.startsWith("https://storage.example/")),
    completeCalls: () => calls.filter((c) => c.url.includes("/complete")),
    deleteCalls: () => calls.filter((c) => c.method === "DELETE"),
    findCall: (predicate) => calls.find(predicate),
  };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

async function resolveCall(call: PendingCall, response: MockResponse): Promise<void> {
  await act(async () => {
    call.deferred.resolve(response);
    await tick();
    await tick();
  });
}

async function rejectCall(call: PendingCall, error: unknown): Promise<void> {
  await act(async () => {
    call.deferred.reject(error);
    await tick();
    await tick();
  });
}

function pngFile(name: string, size: number): File {
  // A deterministic byte payload of the requested size; the component only
  // inspects `type` and `size` client-side.
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i += 7) bytes[i] = (i % 251) + 1;
  return new File([bytes], name, { type: "image/png" });
}

/** Fire the file input's change event with a stubbed FileList (jsdom lacks
 *  a usable DataTransfer for this path). */
function chooseFile(input: HTMLInputElement, file: File): void {
  Object.defineProperty(input, "files", {
    value: [file] as unknown as FileList,
    configurable: true,
  });
  fireEvent.change(input);
}

function frameImage(container: HTMLElement): HTMLImageElement | null {
  return container.querySelector<HTMLImageElement>(".uploader-frame img");
}

function statusParagraph(container: HTMLElement): HTMLElement {
  const p = container.querySelector<HTMLElement>('p[role="status"][aria-live="polite"]');
  if (!p) throw new Error("status paragraph not rendered");
  return p;
}

function renderUploader(currentUrl?: string | null) {
  const utils = render(
    <ImageUploader kind="project_cover" scopeId="proj-1" currentUrl={currentUrl ?? null} label="Cover image" />,
  );
  const container = utils.container;
  const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
  const removeButton = (): HTMLButtonElement | null =>
    utils.queryByRole("button", { name: "Remove" }) as HTMLButtonElement | null;
  return { ...utils, container, input, removeButton };
}

describe("ImageUploader race safety", () => {
  let harness: Harness;
  let createObjectURLSpy: ReturnType<typeof vi.fn>;
  let revokeObjectURLSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    refreshMock.mockClear();

    let blobSequence = 0;
    createObjectURLSpy = vi.fn((_file: Blob) => `blob:mock/${++blobSequence}`);
    revokeObjectURLSpy = vi.fn((_url: string) => undefined);
    Object.defineProperty(URL, "createObjectURL", {
      value: createObjectURLSpy,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      value: revokeObjectURLSpy,
      configurable: true,
      writable: true,
    });

    harness = createHarness();
    vi.stubGlobal("fetch", harness.fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    cleanup();
  });

  it("keeps the existing validation copy and never creates a preview URL for rejected files", () => {
    const { container, input } = renderUploader(null);

    // The neutral helper copy is the default announcement before any attempt.
    expect(statusParagraph(container).textContent).toContain(
      "JPEG, PNG, WebP or AVIF · up to 5 MB.",
    );

    chooseFile(input, new File(["gif"], "x.gif", { type: "image/gif" }));
    expect(statusParagraph(container).textContent).toContain(
      "Choose a JPEG, PNG, WebP or AVIF image.",
    );
    expect(harness.calls).toHaveLength(0);
    expect(createObjectURLSpy).not.toHaveBeenCalled();
    expect(container.querySelector(".uploader-busy")).toBeNull();

    chooseFile(input, pngFile("big.png", 5 * 1024 * 1024 + 1));
    expect(statusParagraph(container).textContent).toContain("Images must be smaller than 5 MB.");
    expect(harness.calls).toHaveLength(0);
    expect(createObjectURLSpy).not.toHaveBeenCalled();
    expect(container.querySelector(".uploader-busy")).toBeNull();
  });

  it("场景一 上传中再上传: the newest upload wins and A's late success changes nothing", async () => {
    const { container, input, removeButton } = renderUploader(OLD_URL);

    // Start upload A and drive it to the complete hop, then leave complete pending.
    chooseFile(input, pngFile("a.png", 10));
    const aPresign = harness.presignCalls()[0]!;
    await resolveCall(
      aPresign,
      jsonResponse({
        mediaId: MEDIA_A,
        upload: { url: "https://storage.example/put-a", method: "PUT", headers: {} },
      }, 201),
    );
    const aPut = harness.putCalls().find((c) => c.url.endsWith("put-a"))!;
    await resolveCall(aPut, putResponse());
    const aComplete = harness.completeCalls().find((c) => c.url.includes(MEDIA_A))!;

    // While A is still unfinished, pick B (the busy input is disabled in the
    // UI; the dispatched change still reaches the handler, as a raced event).
    chooseFile(input, pngFile("b.png", 20));
    expect(createObjectURLSpy).toHaveBeenCalledTimes(2);
    expect(frameImage(container)?.getAttribute("src")).toBe("blob:mock/2");

    // Drive B all the way to a trusted saved URL.
    const bPresign = harness.presignCalls()[1]!;
    expect(JSON.parse(bPresign.body ?? "{}").byteSize).toBe(20);
    await resolveCall(
      bPresign,
      jsonResponse({
        mediaId: MEDIA_B,
        upload: { url: "https://storage.example/put-b", method: "PUT", headers: {} },
      }, 201),
    );
    const bPut = harness.putCalls().find((c) => c.url.endsWith("put-b"))!;
    await resolveCall(bPut, putResponse());
    const bComplete = harness.completeCalls().find((c) => c.url.includes(MEDIA_B))!;
    await resolveCall(bComplete, jsonResponse({ url: B_URL }));

    // B is the last valid operation: preview, announcement and busy all settle.
    expect(frameImage(container)?.getAttribute("src")).toBe(B_URL);
    expect(statusParagraph(container).textContent).toContain("Image saved.");
    expect(container.querySelector(".uploader-busy")).toBeNull();
    expect(container.textContent).not.toContain("Uploading…");
    expect(input.disabled).toBe(false);
    expect(removeButton()).not.toBeNull();
    expect(refreshMock).toHaveBeenCalledTimes(1);

    // Now A's late complete success arrives. It is stale and must be dropped.
    await resolveCall(aComplete, jsonResponse({ url: A_URL }));

    expect(frameImage(container)?.getAttribute("src")).toBe(B_URL);
    expect(statusParagraph(container).textContent).toContain("Image saved.");
    expect(statusParagraph(container).textContent).not.toContain("could not");
    expect(container.querySelector(".uploader-busy")).toBeNull();
    expect(container.textContent).not.toContain("Uploading…");
    expect(refreshMock).toHaveBeenCalledTimes(1);

    // Exactly one revoke per createObjectURL, each URL released once.
    expect(createObjectURLSpy).toHaveBeenCalledTimes(2);
    expect(revokeObjectURLSpy).toHaveBeenCalledTimes(2);
    const created = createObjectURLSpy.mock.results.map((r) => r.value as string);
    const revoked = revokeObjectURLSpy.mock.calls.map((c) => c[0] as string);
    expect(revoked.sort()).toEqual([...created].sort());
    expect(new Set(revoked).size).toBe(2);

    // Both upload chains really ran their requests; nothing was deleted.
    expect(harness.presignCalls()).toHaveLength(2);
    expect(harness.putCalls()).toHaveLength(2);
    expect(harness.completeCalls()).toHaveLength(2);
    expect(harness.deleteCalls()).toHaveLength(0);
  });

  it("场景二 上传中删除: Remove activation during upload is ignored and issues no DELETE", async () => {
    const { container, input, removeButton } = renderUploader(OLD_URL);

    chooseFile(input, pngFile("a.png", 10));
    const aPresign = harness.presignCalls()[0]!;
    // Leave the presign response pending so the upload stays busy.
    expect(container.querySelector(".uploader-busy")).not.toBeNull();
    expect(container.textContent).toContain("Uploading…");

    const remove = removeButton()!;
    expect(remove).not.toBeNull();
    expect(remove.disabled).toBe(true);
    fireEvent.click(remove);

    expect(harness.deleteCalls()).toHaveLength(0);
    expect(harness.presignCalls()).toHaveLength(1);
    // The optimistic preview of the in-flight upload is untouched by the click.
    expect(frameImage(container)?.getAttribute("src")).toBe("blob:mock/1");
    expect(container.querySelector(".uploader-busy")).not.toBeNull();

    // Let the ignored upload finish normally; its result still applies because
    // no delete was ever accepted.
    await resolveCall(
      aPresign,
      jsonResponse({
        mediaId: MEDIA_A,
        upload: { url: "https://storage.example/put-a", method: "PUT", headers: {} },
      }, 201),
    );
    const aPut = harness.putCalls()[0]!;
    await resolveCall(aPut, putResponse());
    const aComplete = harness.completeCalls()[0]!;
    await resolveCall(aComplete, jsonResponse({ url: A_URL }));

    expect(frameImage(container)?.getAttribute("src")).toBe(A_URL);
    expect(statusParagraph(container).textContent).toContain("Image saved.");
    expect(container.querySelector(".uploader-busy")).toBeNull();
    expect(harness.deleteCalls()).toHaveLength(0);
    expect(revokeObjectURLSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectURLSpy.mock.calls[0]?.[0]).toBe("blob:mock/1");
  });

  it("删除进行中不能发起上传: the raced file selection produces no upload requests", async () => {
    const { container, input, removeButton } = renderUploader(OLD_URL);

    fireEvent.click(removeButton()!);
    const deleteCall = harness.deleteCalls()[0]!;
    expect(deleteCall.url).toBe(`/api/uploads/${OLD_URL.slice("/media/".length)}`);
    expect(container.querySelector(".uploader-busy")).not.toBeNull();
    expect(removeButton()?.disabled).toBe(true);
    expect(input.disabled).toBe(true);

    // Raced selection while the DELETE is still in flight.
    chooseFile(input, pngFile("late.png", 30));

    expect(harness.calls).toHaveLength(1);
    expect(harness.presignCalls()).toHaveLength(0);
    expect(statusParagraph(container).textContent).toContain(
      "JPEG, PNG, WebP or AVIF · up to 5 MB.",
    );

    await resolveCall(deleteCall, jsonResponse({ ok: true }, 200));

    expect(frameImage(container)).toBeNull();
    expect(container.querySelector(".uploader-placeholder")?.textContent).toContain("No image yet");
    expect(statusParagraph(container).textContent).toContain("Image removed.");
    expect(container.querySelector(".uploader-busy")).toBeNull();
    expect(removeButton()).toBeNull();
    expect(input.disabled).toBe(false);
    expect(refreshMock).toHaveBeenCalledTimes(1);
  });

  it("场景三 删除后迟到响应: a stale upload that settles after delete never resurrects the image", async () => {
    const { container, input, removeButton } = renderUploader(OLD_URL);

    // U1 (A): reach complete and leave it pending — this is the old request
    // whose late response will arrive after the deletion.
    chooseFile(input, pngFile("a.png", 10));
    const u1Presign = harness.presignCalls()[0]!;
    await resolveCall(
      u1Presign,
      jsonResponse({
        mediaId: MEDIA_A,
        upload: { url: "https://storage.example/put-a", method: "PUT", headers: {} },
      }, 201),
    );
    await resolveCall(harness.putCalls().find((c) => c.url.endsWith("put-a"))!, putResponse());
    const u1Complete = harness.completeCalls().find((c) => c.url.includes(MEDIA_A))!;

    // U2 (B) supersedes U1 and commits a fresh saved image.
    chooseFile(input, pngFile("b.png", 20));
    const u2Presign = harness.presignCalls()[1]!;
    await resolveCall(
      u2Presign,
      jsonResponse({
        mediaId: MEDIA_B,
        upload: { url: "https://storage.example/put-b", method: "PUT", headers: {} },
      }, 201),
    );
    await resolveCall(harness.putCalls().find((c) => c.url.endsWith("put-b"))!, putResponse());
    const u2Complete = harness.completeCalls().find((c) => c.url.includes(MEDIA_B))!;
    await resolveCall(u2Complete, jsonResponse({ url: B_URL }));
    expect(frameImage(container)?.getAttribute("src")).toBe(B_URL);

    // Delete the committed B image and let the DELETE succeed.
    fireEvent.click(removeButton()!);
    const deleteCall = harness.deleteCalls()[0]!;
    expect(deleteCall.url).toBe(`/api/uploads/${B_URL.slice("/media/".length)}`);
    await resolveCall(deleteCall, jsonResponse({ ok: true }, 200));

    expect(frameImage(container)).toBeNull();
    expect(statusParagraph(container).textContent).toContain("Image removed.");
    expect(removeButton()).toBeNull();

    // The stale U1 complete response (success, with an older URL) arrives late,
    // AFTER the deletion has committed.
    await resolveCall(u1Complete, jsonResponse({ url: A_URL }));

    expect(frameImage(container)).toBeNull();
    expect(container.querySelector(".uploader-placeholder")?.textContent).toContain("No image yet");
    expect(statusParagraph(container).textContent).toContain("Image removed.");
    expect(statusParagraph(container).textContent).not.toContain("Image saved.");
    expect(container.querySelector(".uploader-busy")).toBeNull();
    expect(container.textContent).not.toContain("Uploading…");
    expect(refreshMock).toHaveBeenCalledTimes(2); // U2 save + delete only

    // Both temporary URLs were released exactly once.
    expect(createObjectURLSpy).toHaveBeenCalledTimes(2);
    expect(revokeObjectURLSpy).toHaveBeenCalledTimes(2);
    const created = createObjectURLSpy.mock.results.map((r) => r.value as string);
    const revoked = revokeObjectURLSpy.mock.calls.map((c) => c[0] as string);
    expect(revoked.sort()).toEqual([...created].sort());
  });

  it("a stale upload's late failure after a newer save must not surface an error or clear the preview", async () => {
    const { container, input } = renderUploader(OLD_URL);

    // U1 reaches complete and stays pending.
    chooseFile(input, pngFile("a.png", 10));
    const u1Presign = harness.presignCalls()[0]!;
    await resolveCall(
      u1Presign,
      jsonResponse({
        mediaId: MEDIA_A,
        upload: { url: "https://storage.example/put-a", method: "PUT", headers: {} },
      }, 201),
    );
    await resolveCall(harness.putCalls()[0]!, putResponse());
    const u1Complete = harness.completeCalls()[0]!;

    // U2 completes successfully.
    chooseFile(input, pngFile("b.png", 20));
    const u2Presign = harness.presignCalls()[1]!;
    await resolveCall(
      u2Presign,
      jsonResponse({
        mediaId: MEDIA_B,
        upload: { url: "https://storage.example/put-b", method: "PUT", headers: {} },
      }, 201),
    );
    await resolveCall(harness.putCalls()[1]!, putResponse());
    await resolveCall(harness.completeCalls()[1]!, jsonResponse({ url: B_URL }));
    expect(statusParagraph(container).textContent).toContain("Image saved.");

    // U1's late complete fails. The stale failure is dropped.
    await resolveCall(u1Complete, jsonResponse({ error: { message: "verify exploded" } }, 500));

    expect(frameImage(container)?.getAttribute("src")).toBe(B_URL);
    expect(statusParagraph(container).textContent).toContain("Image saved.");
    expect(statusParagraph(container).textContent).not.toContain("verify exploded");
    expect(container.querySelector(".uploader-busy")).toBeNull();
  });

  it("complete failure rolls back to the saved URL from before the operation, not the blob", async () => {
    const { container, input, removeButton } = renderUploader(OLD_URL);

    chooseFile(input, pngFile("c.png", 40));
    const presign = harness.presignCalls()[0]!;
    await resolveCall(
      presign,
      jsonResponse({
        mediaId: MEDIA_C,
        upload: { url: "https://storage.example/put-c", method: "PUT", headers: {} },
      }, 201),
    );
    await resolveCall(harness.putCalls()[0]!, putResponse());
    const complete = harness.completeCalls()[0]!;
    await resolveCall(complete, jsonResponse({ error: { message: "The image could not be verified." } }, 500));

    // The original saved image is back, the error is announced, no blob remains.
    expect(frameImage(container)?.getAttribute("src")).toBe(OLD_URL);
    expect(statusParagraph(container).textContent).toContain("The image could not be verified.");
    expect(container.querySelector(".uploader-busy")).toBeNull();
    expect(input.disabled).toBe(false);
    expect(removeButton()).not.toBeNull();
    expect(refreshMock).not.toHaveBeenCalled();

    expect(createObjectURLSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectURLSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectURLSpy.mock.calls[0]?.[0]).toBe("blob:mock/1");
  });

  it("a rejected network call rolls back to the saved image and reports the failure", async () => {
    const { container, input } = renderUploader(OLD_URL);

    chooseFile(input, pngFile("a.png", 10));
    const presign = harness.presignCalls()[0]!;
    await rejectCall(presign, new Error("network down"));

    expect(frameImage(container)?.getAttribute("src")).toBe(OLD_URL);
    expect(statusParagraph(container).textContent).toContain("network down");
    expect(container.querySelector(".uploader-busy")).toBeNull();
    expect(input.disabled).toBe(false);
    expect(createObjectURLSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectURLSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectURLSpy.mock.calls[0]?.[0]).toBe("blob:mock/1");
  });

  it("rollback baseline tracks the latest committed URL across consecutive replacements", async () => {
    const { container, input } = renderUploader(OLD_URL);

    // First replacement commits B.
    chooseFile(input, pngFile("b.png", 20));
    await resolveCall(
      harness.presignCalls()[0]!,
      jsonResponse({
        mediaId: MEDIA_B,
        upload: { url: "https://storage.example/put-b", method: "PUT", headers: {} },
      }, 201),
    );
    await resolveCall(harness.putCalls()[0]!, putResponse());
    await resolveCall(harness.completeCalls()[0]!, jsonResponse({ url: B_URL }));
    expect(frameImage(container)?.getAttribute("src")).toBe(B_URL);

    // Second replacement D fails at complete: rollback must be B (the saved
    // address before D), never the original OLD_URL or D's blob.
    chooseFile(input, pngFile("d.png", 50));
    await resolveCall(
      harness.presignCalls()[1]!,
      jsonResponse({
        mediaId: MEDIA_C,
        upload: { url: "https://storage.example/put-d", method: "PUT", headers: {} },
      }, 201),
    );
    await resolveCall(harness.putCalls()[1]!, putResponse());
    await resolveCall(
      harness.completeCalls()[1]!,
      jsonResponse({ error: { message: "The image could not be verified." } }, 500),
    );

    expect(frameImage(container)?.getAttribute("src")).toBe(B_URL);
    expect(statusParagraph(container).textContent).toContain("The image could not be verified.");
    expect(createObjectURLSpy).toHaveBeenCalledTimes(2);
    expect(revokeObjectURLSpy).toHaveBeenCalledTimes(2);
    const created = createObjectURLSpy.mock.results.map((r) => r.value as string);
    const revoked = revokeObjectURLSpy.mock.calls.map((c) => c[0] as string);
    expect(revoked.sort()).toEqual([...created].sort());
  });

  it("delete failure keeps the original image and shows the error; a later retry can succeed", async () => {
    const { container, removeButton } = renderUploader(SAVED_URL);

    fireEvent.click(removeButton()!);
    const failedDelete = harness.deleteCalls()[0]!;
    await resolveCall(
      failedDelete,
      jsonResponse({ error: { message: "The image could not be removed." } }, 500),
    );

    expect(frameImage(container)?.getAttribute("src")).toBe(SAVED_URL);
    expect(statusParagraph(container).textContent).toContain("The image could not be removed.");
    expect(container.querySelector(".uploader-busy")).toBeNull();
    expect(removeButton()).not.toBeNull();
    expect(removeButton()?.disabled).toBe(false);
    expect(refreshMock).not.toHaveBeenCalled();

    // Retry the removal; this time it succeeds and the preview clears.
    fireEvent.click(removeButton()!);
    const successfulDelete = harness.deleteCalls()[1]!;
    expect(successfulDelete.url).toBe(`/api/uploads/${SAVED_URL.slice("/media/".length)}`);
    await resolveCall(successfulDelete, jsonResponse({ ok: true }, 200));

    expect(frameImage(container)).toBeNull();
    expect(statusParagraph(container).textContent).toContain("Image removed.");
    expect(removeButton()).toBeNull();
    expect(refreshMock).toHaveBeenCalledTimes(1);
  });

  it("preserves the accessible status wiring and busy announcement during an upload", async () => {
    const { container, input } = renderUploader(OLD_URL);
    const status = statusParagraph(container);
    expect(status.getAttribute("role")).toBe("status");
    expect(status.getAttribute("aria-live")).toBe("polite");
    expect(input.getAttribute("aria-describedby")).toBe(status.id);
    expect(input.getAttribute("accept")).toBe("image/jpeg,image/png,image/webp,image/avif");

    chooseFile(input, pngFile("a.png", 10));
    const busyAnnouncement = container.querySelector<HTMLElement>('span[role="status"]');
    // There are two role=status nodes while busy: the live paragraph and the
    // busy label. The busy label carries the unchanged "Uploading…" copy.
    const busyLabels = [...container.querySelectorAll<HTMLElement>('span[role="status"]')].map(
      (node) => node.textContent,
    );
    expect(busyLabels).toContain("Uploading…");
    expect(busyAnnouncement).not.toBeNull();

    await resolveCall(harness.presignCalls()[0]!, jsonResponse({
      mediaId: MEDIA_A,
      upload: { url: "https://storage.example/put-a", method: "PUT", headers: {} },
    }, 201));
    await resolveCall(harness.putCalls()[0]!, putResponse());
    await resolveCall(harness.completeCalls()[0]!, jsonResponse({ url: A_URL }));

    expect([...container.querySelectorAll<HTMLElement>('span[role="status"]')].map((n) => n.textContent)).not.toContain(
      "Uploading…",
    );
  });

  it("renders the wide frame and label/hint for project covers", () => {
    const { container, getByText } = render(
      <ImageUploader
        kind="club_cover"
        label="Cover image"
        hint="Wide image, about 16:9."
        currentUrl={B_URL}
      />,
    );
    expect(container.querySelector(".uploader-frame")?.classList.contains("uploader-avatar")).toBe(false);
    expect(getByText("Cover image")).toBeTruthy();
    expect(getByText("Wide image, about 16:9.")).toBeTruthy();
    expect(frameImage(container)?.getAttribute("src")).toBe(B_URL);
  });
});
