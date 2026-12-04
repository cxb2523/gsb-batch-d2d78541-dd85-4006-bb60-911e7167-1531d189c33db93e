"use client";

import { useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";

const MAX_BYTES = 5 * 1024 * 1024;
const ACCEPTED = ["image/jpeg", "image/png", "image/webp", "image/avif"];
/** Only a server-confirmed `/media/<uuid>` URL can be addressed by Remove. */
const SAVED_URL_PATTERN = /^\/media\/([0-9a-f-]{36})$/i;

type Kind = "avatar" | "club_logo" | "club_cover" | "project_cover" | "event_cover";

interface Props {
  kind: Kind;
  scopeId?: string | null;
  currentUrl?: string | null;
  label: string;
  hint?: string;
  /** `avatar` renders a circle; everything else a wide 16:9 frame. */
  shape?: "avatar" | "wide";
  /** Server-provided fallback preview (e.g. a monogram) when no image exists. */
  fallback?: React.ReactNode;
}

type Phase = "idle" | "upload" | "delete";

/**
 * Uploads an image straight to object storage:
 *   1. ask the server to authorize the upload and presign a PUT,
 *   2. send the bytes to that URL (never through our own server in production),
 *   3. ask the server to verify and attach the result.
 * The preview switches immediately, but the saved URL only appears after
 * step 3 — a failed upload never leaves a broken image behind.
 *
 * Concurrency rules:
 *   • Every accepted operation receives a monotonic generation token. A
 *     continuation whose token is no longer current (a newer upload started,
 *     or a delete took over) is stale and must never touch preview, error or
 *     busy state — its late success/failure is dropped.
 *   • Upload and delete are mutually exclusive: a delete in flight rejects new
 *     uploads, and an upload in flight rejects deletes (the controls are
 *     `disabled={busy}` as well, so this guard only backs raced/programmatic
 *     activation).
 *   • The URL returned by `/complete` is the only trusted saved address.
 *     Failures roll the preview back to the saved address that existed before
 *     the operation started (tracked in a ref), never to an optimistic blob
 *     or another run's intermediate preview.
 *   • Each upload run creates exactly one object URL and revokes that same URL
 *     exactly once in its own `finally`; server URLs are never revoked.
 */
export function ImageUploader({ kind, scopeId, currentUrl, label, hint, shape = "wide", fallback }: Props) {
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const router = useRouter();
  // Always-current router handle so the (once-created) async closures call the
  // latest router without re-creating the race state.
  const routerRef = useRef(router);
  routerRef.current = router;

  // Last server-confirmed saved address. This is the rollback anchor and the
  // target of Remove; it changes only on a successful complete or DELETE.
  const [savedUrl, setSavedUrl] = useState<string | null>(currentUrl ?? null);
  const savedUrlRef = useRef<string | null>(currentUrl ?? null);
  // Monotonic generation: only the newest accepted operation may apply state.
  const operationSeqRef = useRef(0);
  // Which kind of operation currently owns the busy state (mutex).
  const phaseRef = useRef<Phase>("idle");

  const [preview, setPreview] = useState<string | null>(currentUrl ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const savedMediaId = savedUrl?.match(SAVED_URL_PATTERN)?.[1] ?? null;

  function commitSavedUrl(url: string | null) {
    savedUrlRef.current = url;
    setSavedUrl(url);
  }

  async function upload(file: File) {
    setError(null);
    setMessage(null);
    if (!ACCEPTED.includes(file.type)) {
      setError("Choose a JPEG, PNG, WebP or AVIF image.");
      return;
    }
    if (file.size > MAX_BYTES) {
      setError("Images must be smaller than 5 MB.");
      return;
    }

    // A removal owns the bus: starting an upload meanwhile would interleave
    // two mutations of the same attachment. Ignore the request entirely.
    if (phaseRef.current === "delete") return;

    // A new upload supersedes every earlier unfinished upload (or delete that
    // somehow reached this point): bump the generation so their continuations
    // become stale. Re-entrant uploads while `phase === "upload"` are allowed
    // precisely so the newest selection wins.
    const runId = ++operationSeqRef.current;
    phaseRef.current = "upload";
    const isCurrentRun = () => operationSeqRef.current === runId;

    const optimisticUrl = URL.createObjectURL(file);
    // Trusted saved address before this run — the rollback baseline even when
    // an earlier overlapping upload had already swapped the preview to a blob.
    const savedBeforeRun = savedUrlRef.current;

    setPreview(optimisticUrl);
    setBusy(true);

    try {
      const presignResponse = await fetch("/api/uploads", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind, scopeId: scopeId ?? null, contentType: file.type, byteSize: file.size }),
      });
      const presign = (await presignResponse.json().catch(() => ({}))) as {
        mediaId?: string;
        upload?: { url: string; method: string; headers: Record<string, string> };
        error?: { message?: string };
      };
      if (!presignResponse.ok || !presign.mediaId || !presign.upload) {
        throw new Error(presign.error?.message ?? "The upload could not be started.");
      }

      const put = await fetch(presign.upload.url, {
        method: presign.upload.method,
        headers: presign.upload.headers,
        body: file,
      });
      if (!put.ok) throw new Error("The image did not reach storage. Try again.");

      const completeResponse = await fetch(`/api/uploads/${presign.mediaId}/complete`, { method: "POST" });
      const completed = (await completeResponse.json().catch(() => ({}))) as {
        url?: string;
        error?: { message?: string };
      };
      if (!completeResponse.ok || !completed.url) {
        throw new Error(completed.error?.message ?? "The image could not be verified.");
      }

      // Superseded by a newer operation: its late success must not rewrite the
      // preview, announcement or busy marker of the last valid operation.
      if (!isCurrentRun()) return;

      // `completed.url` from the complete endpoint is the only trusted saved
      // address; the optimistic blob and any guessed path are never saved.
      commitSavedUrl(completed.url);
      setPreview(completed.url);
      setMessage("Image saved.");
      routerRef.current.refresh();
    } catch (cause) {
      // A stale run's late failure is dropped just like its late success.
      if (!isCurrentRun()) return;
      // Roll back to the saved address from before this run, not the optimistic
      // intermediate preview (which may itself have been superseded).
      setPreview(savedBeforeRun);
      setError(cause instanceof Error ? cause.message : "The upload failed.");
    } finally {
      // Release only this run's own temporary URL, exactly once.
      URL.revokeObjectURL(optimisticUrl);
      if (inputRef.current) inputRef.current.value = "";
      if (isCurrentRun()) {
        phaseRef.current = "idle";
        setBusy(false);
      }
    }
  }

  async function remove() {
    const targetUrl = savedUrlRef.current;
    const mediaId = targetUrl?.match(SAVED_URL_PATTERN)?.[1] ?? null;
    if (!mediaId) return;
    // An upload in flight owns the bus; removal is not allowed until it settles.
    // The button is `disabled={busy}` in the UI; this guards raced activation.
    if (phaseRef.current !== "idle") return;

    const runId = ++operationSeqRef.current;
    phaseRef.current = "delete";
    const isCurrentRun = () => operationSeqRef.current === runId;
    const savedBeforeRun = savedUrlRef.current;

    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const response = await fetch(`/api/uploads/${mediaId}`, { method: "DELETE" });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
        throw new Error(body.error?.message ?? "The image could not be removed.");
      }
      if (!isCurrentRun()) return;
      commitSavedUrl(null);
      setPreview(null);
      setMessage("Image removed.");
      routerRef.current.refresh();
    } catch (cause) {
      if (!isCurrentRun()) return;
      // Removal failed: keep the original saved image and surface the error.
      setPreview(savedBeforeRun);
      setError(cause instanceof Error ? cause.message : "The image could not be removed.");
    } finally {
      if (isCurrentRun()) {
        phaseRef.current = "idle";
        setBusy(false);
      }
    }
  }

  return (
    <div className="uploader">
      <div className={`uploader-frame${shape === "avatar" ? " uploader-avatar" : ""}`}>
        {preview ? (
          // The image URL is same-origin (`/media/…`) and already validated server-side.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={preview} alt="" width={shape === "avatar" ? 96 : 480} height={shape === "avatar" ? 96 : 270} />
        ) : (
          <div className="uploader-placeholder">{fallback ?? <span className="small muted">No image yet</span>}</div>
        )}
        {busy ? <div className="uploader-busy" aria-hidden="true" /> : null}
      </div>

      <div className="uploader-controls">
        <span className="small" style={{ fontWeight: 600 }}>{label}</span>
        {hint ? <span className="tiny muted">{hint}</span> : null}
        <div className="row" style={{ gap: 8, marginTop: 6 }}>
          <label className="btn btn-secondary btn-sm" htmlFor={inputId} aria-disabled={busy}>
            {preview ? "Replace image" : "Choose image"}
          </label>
          <input
            ref={inputRef}
            id={inputId}
            className="sr-only"
            type="file"
            accept={ACCEPTED.join(",")}
            disabled={busy}
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void upload(file);
            }}
            aria-describedby={`${inputId}-status`}
          />
          {savedMediaId ? (
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void remove()} disabled={busy}>
              Remove
            </button>
          ) : null}
          {busy ? <span className="small muted" role="status">Uploading…</span> : null}
        </div>
        <p id={`${inputId}-status`} className="tiny" role="status" aria-live="polite" style={{ margin: "6px 0 0" }}>
          {error ? <span style={{ color: "var(--danger)" }}>{error}</span> : message ?? "JPEG, PNG, WebP or AVIF · up to 5 MB."}
        </p>
      </div>
    </div>
  );
}
