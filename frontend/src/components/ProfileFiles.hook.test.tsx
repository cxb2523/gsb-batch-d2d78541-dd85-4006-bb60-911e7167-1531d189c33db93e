import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProfileFile } from "../lib/api";
import { useProfileFiles } from "./ProfileFiles";

vi.mock("../lib/api", () => ({
  api: {
    listProfileFiles: vi.fn(),
    uploadProfileFile: vi.fn(),
    deleteProfileFile: vi.fn(),
  },
}));

import { api } from "../lib/api";

const mockApi = api as unknown as {
  listProfileFiles: ReturnType<typeof vi.fn>;
  uploadProfileFile: ReturnType<typeof vi.fn>;
  deleteProfileFile: ReturnType<typeof vi.fn>;
};

function profileFile(profileId: string, id: string): ProfileFile {
  return {
    id,
    profile_id: profileId,
    name: `${id}.txt`,
    size: 10,
    kind: "upload",
    state: "ready",
    content_type: "text/plain",
    created_at: "2026-01-01T00:00:00Z",
    container_path: `/data/artifacts/${profileId}/${id}`,
  };
}

/** A promise plus its external resolve/reject handles. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  // A deferred that may reject after the test has moved on must never surface
  // as an unhandled rejection.
  promise.catch(() => {});
  return { promise, resolve, reject };
}

const uploaded = () => new File([new Uint8Array([1])], "notes.txt", { type: "text/plain" });

const renderFilesHook = (initialId = "p1") =>
  renderHook(({ id }: { id: string }) => useProfileFiles(id), {
    initialProps: { id: initialId },
  });

describe("useProfileFiles profile switching", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("starts each profile with an empty list and refetches for the new profileId", async () => {
    const p1List = deferred<ProfileFile[]>();
    const p2List = deferred<ProfileFile[]>();
    mockApi.listProfileFiles
      .mockImplementationOnce((id: string) => {
        expect(id).toBe("p1");
        return p1List.promise;
      })
      .mockImplementationOnce((id: string) => {
        expect(id).toBe("p2");
        return p2List.promise;
      });

    const { result, rerender } = renderFilesHook();
    expect(result.current.files).toEqual([]);

    // Resolve p1's list, then switch before p2's request resolves.
    p1List.resolve([profileFile("p1", "f1")]);
    await waitFor(() => expect(result.current.files).toHaveLength(1));

    rerender({ id: "p2" });
    // The old list is dropped immediately.
    expect(result.current.files).toEqual([]);
    expect(mockApi.listProfileFiles).toHaveBeenLastCalledWith("p2");

    p2List.resolve([profileFile("p2", "f2")]);
    await waitFor(() => {
      expect(result.current.files.map((f) => f.id)).toEqual(["f2"]);
    });
  });

  it("does not let a slow listing from the previous profile overwrite the new one", async () => {
    const p1List = deferred<ProfileFile[]>();
    mockApi.listProfileFiles
      .mockImplementationOnce(() => p1List.promise)
      .mockResolvedValueOnce([profileFile("p2", "f2")]);

    const { result, rerender } = renderFilesHook();

    // Switch while p1's listing is still pending.
    rerender({ id: "p2" });
    expect(result.current.files).toEqual([]);

    // p2's own listing resolves and is shown.
    await waitFor(() => expect(result.current.files.map((f) => f.id)).toEqual(["f2"]));

    // The stale p1 response lands afterwards — it must be ignored.
    p1List.resolve([profileFile("p1", "stale")]);
    await act(async () => {
      await p1List.promise;
    });
    expect(result.current.files.map((f) => f.id)).toEqual(["f2"]);
  });

  it("hides the previous profile's upload/failure toasts on the new profile", async () => {
    const p1Upload = deferred<ProfileFile>();
    mockApi.listProfileFiles.mockResolvedValue([]);
    mockApi.uploadProfileFile.mockImplementationOnce(() => p1Upload.promise);

    const { result, rerender } = renderFilesHook();
    await waitFor(() => expect(result.current.files).toEqual([]));

    // Fire and forget: the upload promise stays pending until we settle it later.
    act(() => {
      void result.current.uploadFiles([uploaded()]);
    });
    await waitFor(() => expect(result.current.uploading).toBe(true));
    expect(result.current.transfers).toHaveLength(1);

    // Switch mid-upload: every in-flight indicator must vanish with the profile.
    act(() => rerender({ id: "p2" }));
    expect(result.current.transfers).toEqual([]);
    expect(result.current.uploading).toBe(false);
    expect(result.current.error).toBeNull();

    // The upload then fails against p1 — the failure must not surface on p2.
    p1Upload.reject(new Error("network down"));
    await act(async () => {
      await expect(p1Upload.promise).rejects.toThrow("network down");
    });
    expect(result.current.transfers).toEqual([]);
    expect(result.current.error).toBeNull();
    expect(result.current.uploading).toBe(false);
  });

  it("never writes an upload that completes after the switch into the new profile's list", async () => {
    const p1Upload = deferred<ProfileFile>();
    mockApi.listProfileFiles.mockResolvedValue([]);
    mockApi.uploadProfileFile.mockImplementationOnce(() => p1Upload.promise);

    const { result, rerender } = renderFilesHook();
    await waitFor(() => expect(result.current.files).toEqual([]));

    act(() => {
      void result.current.uploadFiles([uploaded()]);
    });
    await waitFor(() => expect(result.current.uploading).toBe(true));

    act(() => rerender({ id: "p2" }));
    expect(result.current.files).toEqual([]);

    // p1's upload succeeds after the switch; the returned row belongs to p1
    // and must not appear among p2's files or toasts.
    p1Upload.resolve(profileFile("p1", "late-upload"));
    await act(async () => {
      await p1Upload.promise;
    });
    expect(result.current.files).toEqual([]);
    expect(result.current.transfers).toEqual([]);
    expect(result.current.uploading).toBe(false);

    // p2's own upload still works normally after the switch.
    const p2Upload = deferred<ProfileFile>();
    mockApi.uploadProfileFile.mockImplementationOnce(() => p2Upload.promise);
    act(() => {
      void result.current.uploadFiles([uploaded()]);
    });
    p2Upload.resolve(profileFile("p2", "fresh-upload"));
    await act(async () => {
      await p2Upload.promise;
    });
    expect(result.current.files.map((f) => f.id)).toEqual(["fresh-upload"]);
    expect(result.current.transfers.map((t) => t.state)).toEqual(["done"]);
  });

  it("stops updating state after unmount even when requests settle late", async () => {
    const list = deferred<ProfileFile[]>();
    const upload = deferred<ProfileFile>();
    mockApi.listProfileFiles.mockImplementationOnce(() => list.promise);
    mockApi.uploadProfileFile.mockImplementationOnce(() => upload.promise);

    // Spy on React's error channel: a setState after unmount would log here.
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    const { result, unmount } = renderHook(() => useProfileFiles("p1"));
    act(() => {
      void result.current.uploadFiles([uploaded()]);
    });
    await waitFor(() => expect(result.current.uploading).toBe(true));

    unmount();

    // Neither resolution path may touch the unmounted component.
    list.resolve([profileFile("p1", "f1")]);
    upload.resolve(profileFile("p1", "f2"));
    await act(async () => {
      await Promise.allSettled([list.promise, upload.promise]);
    });

    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });
});
