/**
 * @module Checkout/Hooks/LastRequest
 * @description Small, framework-agnostic helper that keeps asynchronous work consistent with the
 * latest user selection. Every location change starts a new request; the token of that request is
 * compared with the latest one before any result (success or failure) is applied.
 */

export type LatestRequestOutcome = "applied" | "failed" | "stale";

export class LatestRequest {
  private token = 0;

  /**
   * Start a new request. All previously started requests become stale.
   * @returns the token identifying this request.
   */
  begin(): number {
    this.token += 1;
    return this.token;
  }

  /**
   * Invalidate every outstanding request without starting a new one (e.g. the location was cleared).
   */
  invalidate(): void {
    this.token += 1;
  }

  /**
   * Whether the given token still belongs to the most recent request.
   */
  isLatest(token: number): boolean {
    return token === this.token;
  }
}

export interface LatestRequestHandlers<T> {
  onSuccess: (value: T, token: number) => void;
  onFailure: (error: unknown, token: number) => void;
  /** Called exactly once for the latest request, regardless of success or failure. */
  onSettled?: (token: number) => void;
}

/**
 * Runs `request` and applies its handlers only when its token is still the latest.
 * Stale responses are discarded: they must not write state, clear state, or end loading indicators.
 */
export async function runLatestRequest<T>(guard: LatestRequest, request: () => Promise<T>, handlers: LatestRequestHandlers<T>): Promise<LatestRequestOutcome> {
  const token = guard.begin();

  let result: { ok: true; value: T } | { ok: false; error: unknown };
  try {
    result = { ok: true, value: await request() };
  } catch (error) {
    result = { ok: false, error };
  }

  // Ignore everything produced by a superseded request: data and failures alike.
  if (!guard.isLatest(token)) return "stale";

  try {
    if (result.ok) {
      handlers.onSuccess(result.value, token);
    } else {
      handlers.onFailure(result.error, token);
    }
  } finally {
    handlers.onSettled?.(token);
  }

  return result.ok ? "applied" : "failed";
}
