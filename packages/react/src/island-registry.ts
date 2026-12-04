import type { IslandEnvelope, IslandHandle } from '@next-federation/protocol'
import { logger } from '@next-federation/sdk'
import { releaseStylesheets, retainStylesheets } from './stylesheet-registry.ts'

/** One island root, keyed to its container node. */
export type IslandEntry = {
  el: HTMLElement
  /** Set once `mountIsland` returned; `null` while booting, inert or destroyed. */
  handle: IslandHandle | null
  /** True once the bootstrap reported that hydration committed. */
  hydrated: boolean
  /** Envelope the container's HTML came from; hydration must use this one. */
  original: IslandEnvelope
  /** Newest envelope seen; applied with `update` once hydrated. */
  latest: IslandEnvelope
  buildId: string
  bootstrap: string
  /**
   * Stylesheet hrefs this entry currently retains in the head. A new build
   * swaps the set atomically; the entry holds exactly one reference each.
   */
  css: readonly string[]
}

// Keyed to the node, never to an effect: StrictMode and hidden <Activity>
// re-run effects on the same node, and must find the same root.
const entries = new WeakMap<HTMLElement, IslandEntry>()
// Strong references only for the sweep; an entry leaves on destroy.
const live = new Set<IslandEntry>()

/**
 * How often the background sweep runs while any island is registered. Needed
 * because a node removed while inside a hidden `<Activity>` gets no second
 * effect cleanup, so nothing else would notice it left the document.
 */
export const SWEEP_INTERVAL_MS = 1000
let sweepTimer: ReturnType<typeof setInterval> | null = null

function syncSweepTimer(): void {
  if (live.size === 0) {
    if (sweepTimer !== null) clearInterval(sweepTimer)
    sweepTimer = null
  } else if (sweepTimer === null && typeof setInterval === 'function') {
    sweepTimer = setInterval(sweep, SWEEP_INTERVAL_MS)
  }
}

export function getEntry(el: HTMLElement): IslandEntry | undefined {
  return entries.get(el)
}

/**
 * Registers a fresh entry for `el`, replacing any previous one. The caller
 * destroys the previous entry first (see `rebootstrap`); the stylesheet
 * references the entry takes are released again in `destroyEntry`.
 */
export function registerEntry(
  el: HTMLElement,
  envelope: IslandEnvelope
): IslandEntry {
  const css = [...new Set(envelope.css)]
  const entry: IslandEntry = {
    el,
    handle: null,
    hydrated: false,
    original: envelope,
    latest: envelope,
    buildId: envelope.buildId,
    bootstrap: envelope.bootstrap,
    css,
  }
  entries.set(el, entry)
  live.add(entry)
  retainStylesheets(css)
  syncSweepTimer()
  return entry
}

/**
 * Replaces a live entry on its node with a fresh one for a new build
 * (re-bootstrap), transferring the stylesheet references instead of
 * dropping them: an href both envelopes reference keeps its single count
 * and its head link, an href the new build no longer references loses one
 * count, and a new href gains one. The old entry's handle is destroyed once,
 * exactly as `destroyEntry` would.
 */
export function replaceEntry(
  stale: IslandEntry,
  envelope: IslandEnvelope
): IslandEntry {
  const css = [...new Set(envelope.css)]
  const kept = new Set(css)
  releaseStylesheets(stale.css.filter((href) => !kept.has(href)))
  retainStylesheets(css.filter((href) => !stale.css.includes(href)))

  const { handle } = stale
  stale.handle = null
  stale.hydrated = false
  live.delete(stale)
  if (entries.get(stale.el) === stale) entries.delete(stale.el)

  const entry: IslandEntry = {
    el: stale.el,
    handle: null,
    hydrated: false,
    original: envelope,
    latest: envelope,
    buildId: envelope.buildId,
    bootstrap: envelope.bootstrap,
    css,
  }
  entries.set(entry.el, entry)
  live.add(entry)
  syncSweepTimer()
  if (!handle) return entry
  try {
    handle.destroy()
  } catch (error) {
    logger.error(
      'NF-012',
      `Island "${entry.original.remote}" (build ${entry.buildId}) failed to unmount.`,
      error
    )
  }
  return entry
}

/** Idempotent. Never forgets a newer entry registered for the same node. */
export function destroyEntry(entry: IslandEntry): void {
  const { handle } = entry
  entry.handle = null
  entry.hydrated = false
  const wasLive = live.delete(entry)
  if (entries.get(entry.el) === entry) entries.delete(entry.el)
  // Release once per entry: a second destroy call finds the entry already
  // gone from `live`, so the counts cannot drift below zero.
  if (wasLive) releaseStylesheets(entry.css)
  syncSweepTimer()
  if (!handle) return
  try {
    handle.destroy()
  } catch (error) {
    logger.error(
      'NF-012',
      `Island "${entry.original.remote}" (build ${entry.buildId}) failed to unmount.`,
      error
    )
  }
}

/** Tears down every root whose container left the document. */
export function sweep(): void {
  for (const entry of live) if (!entry.el.isConnected) destroyEntry(entry)
}

/** Number of island roots currently mounted on the page (hydrated or hydrating). */
export function getLiveIslandCount(): number {
  sweep()
  let n = 0
  for (const entry of live) if (entry.handle) n++
  return n
}
