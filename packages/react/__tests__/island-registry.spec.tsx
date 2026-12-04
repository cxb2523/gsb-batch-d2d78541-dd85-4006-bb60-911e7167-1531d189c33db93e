import type { IslandEnvelope, IslandHandle } from '@next-federation/protocol'
import { logger } from '@next-federation/sdk'
import {
  destroyEntry,
  getEntry,
  getLiveIslandCount,
  registerEntry,
  replaceEntry,
  SWEEP_INTERVAL_MS,
  sweep,
} from '../src/island-registry.ts'
import {
  getStylesheetRefCount,
  resetStylesheetRefs,
} from '../src/stylesheet-registry.ts'

const CSS_A = 'https://cdn.example.com/a.css'
const CSS_B = 'https://cdn.example.com/b.css'
const CSS_C = 'https://cdn.example.com/c.css'

const envelope = {
  remote: 'shop',
  buildId: 'b1',
  bootstrap: 'https://shop.example.com/_nf/b1/bootstrap.js',
  css: [CSS_A, CSS_B, CSS_A],
} as IslandEnvelope

const headLinks = () =>
  [
    ...document.head.querySelectorAll<HTMLLinkElement>(
      'link[rel="stylesheet"][data-nf-css]'
    ),
  ].map((l) => l.getAttribute('href'))

function handle(): IslandHandle & { destroy: ReturnType<typeof rs.fn> } {
  return { update: rs.fn(), destroy: rs.fn() }
}

const nodes: HTMLElement[] = []
function node(connected = true): HTMLElement {
  const el = document.createElement('div')
  if (connected) document.body.appendChild(el)
  nodes.push(el)
  return el
}

afterEach(() => {
  for (const el of nodes.splice(0)) {
    const entry = getEntry(el)
    if (entry) destroyEntry(entry)
    el.remove()
  }
  resetStylesheetRefs()
  document.head.innerHTML = ''
  rs.restoreAllMocks()
})

describe('island registry', () => {
  test('entries are keyed to the container node', () => {
    const el = node()
    const entry = registerEntry(el, envelope)
    expect(getEntry(el)).toBe(entry)
    expect(getEntry(node())).toBeUndefined()
    expect(entry).toMatchObject({
      el,
      handle: null,
      original: envelope,
      latest: envelope,
      buildId: 'b1',
      bootstrap: envelope.bootstrap,
    })
  })

  test('the live count only counts hydrated roots', () => {
    const a = registerEntry(node(), envelope)
    registerEntry(node(), envelope)
    expect(getLiveIslandCount()).toBe(0)
    a.handle = handle()
    expect(getLiveIslandCount()).toBe(1)
  })

  test('destroyEntry destroys the handle once and forgets the node', () => {
    const el = node()
    const entry = registerEntry(el, envelope)
    const h = handle()
    entry.handle = h
    destroyEntry(entry)
    destroyEntry(entry)
    expect(h.destroy).toHaveBeenCalledTimes(1)
    expect(entry.handle).toBeNull()
    expect(getEntry(el)).toBeUndefined()
    expect(getLiveIslandCount()).toBe(0)
  })

  test('destroying a stale entry keeps a newer entry for the same node', () => {
    const el = node()
    const stale = registerEntry(el, envelope)
    const fresh = registerEntry(el, envelope)
    destroyEntry(stale)
    expect(getEntry(el)).toBe(fresh)
  })

  test('sweep destroys only entries whose node left the document', () => {
    const kept = registerEntry(node(), envelope)
    const goneEl = node()
    const gone = registerEntry(goneEl, envelope)
    const keptHandle = handle()
    const goneHandle = handle()
    kept.handle = keptHandle
    gone.handle = goneHandle
    goneEl.remove()
    sweep()
    expect(goneHandle.destroy).toHaveBeenCalledTimes(1)
    expect(keptHandle.destroy).not.toHaveBeenCalled()
    expect(getEntry(goneEl)).toBeUndefined()
    expect(getLiveIslandCount()).toBe(1)
  })

  test('getLiveIslandCount sweeps detached roots first', () => {
    const el = node()
    const entry = registerEntry(el, envelope)
    const h = handle()
    entry.handle = h
    el.remove()
    expect(getLiveIslandCount()).toBe(0)
    expect(h.destroy).toHaveBeenCalledTimes(1)
  })

  test('a background sweep runs only while islands are registered', () => {
    rs.useFakeTimers()
    try {
      expect(rs.getTimerCount()).toBe(0)
      const el = node()
      const entry = registerEntry(el, envelope)
      const h = handle()
      entry.handle = h
      expect(rs.getTimerCount()).toBe(1)
      el.remove()
      rs.advanceTimersByTime(SWEEP_INTERVAL_MS)
      expect(h.destroy).toHaveBeenCalledTimes(1)
      expect(getEntry(el)).toBeUndefined()
      expect(rs.getTimerCount()).toBe(0)
    } finally {
      rs.useRealTimers()
    }
  })

  test('a throwing destroy is logged and the entry is still removed', () => {
    const error = rs.spyOn(logger, 'error').mockImplementation(() => {})
    const el = node()
    const entry = registerEntry(el, envelope)
    const failure = new Error('unmount failed')
    entry.handle = {
      update() {},
      destroy() {
        throw failure
      },
    }
    destroyEntry(entry)
    expect(getEntry(el)).toBeUndefined()
    expect(getLiveIslandCount()).toBe(0)
    expect(error).toHaveBeenCalledWith('NF-012', expect.any(String), failure)
  })

  describe('stylesheet reference counts', () => {
    test('registering retains each unique href once and adds one head link', () => {
      const el = node()
      registerEntry(el, envelope)
      expect(getStylesheetRefCount(CSS_A)).toBe(1)
      expect(getStylesheetRefCount(CSS_B)).toBe(1)
      expect(headLinks().sort()).toEqual([CSS_A, CSS_B].sort())
    })

    test('two entries sharing an href keep one count per entry and one link', () => {
      registerEntry(node(), envelope)
      registerEntry(node(), envelope)
      expect(getStylesheetRefCount(CSS_A)).toBe(2)
      expect(getStylesheetRefCount(CSS_B)).toBe(2)
      expect(headLinks().sort()).toEqual([CSS_A, CSS_B].sort())
    })

    test('destroying one of two users releases one count but keeps the link', () => {
      const first = registerEntry(node(), envelope)
      registerEntry(node(), envelope)
      destroyEntry(first)
      expect(getStylesheetRefCount(CSS_A)).toBe(1)
      expect(getStylesheetRefCount(CSS_B)).toBe(1)
      expect(headLinks().sort()).toEqual([CSS_A, CSS_B].sort())
    })

    test('the last destroy removes the links and resets the counts to zero', () => {
      const entry = registerEntry(node(), envelope)
      destroyEntry(entry)
      expect(getStylesheetRefCount(CSS_A)).toBe(0)
      expect(getStylesheetRefCount(CSS_B)).toBe(0)
      expect(headLinks()).toEqual([])
    })

    test('a duplicate destroy never releases twice or drifts the count', () => {
      registerEntry(node(), envelope)
      const other = registerEntry(node(), envelope)
      const stale = getEntry(other.el)!
      destroyEntry(stale)
      destroyEntry(stale)
      // The second user keeps exactly one count, never zero or negative.
      expect(getStylesheetRefCount(CSS_A)).toBe(1)
      expect(getStylesheetRefCount(CSS_B)).toBe(1)
      expect(headLinks().sort()).toEqual([CSS_A, CSS_B].sort())
    })

    test('a repeated registration on the same node replaces the old entry without leaking its counts', () => {
      const el = node()
      const first = registerEntry(el, envelope)
      const second = registerEntry(el, envelope)
      expect(getEntry(el)).toBe(second)
      // The caller must still destroy the stale entry explicitly; doing so
      // leaves only the new entry's single count.
      destroyEntry(first)
      expect(getStylesheetRefCount(CSS_A)).toBe(1)
      expect(getStylesheetRefCount(CSS_B)).toBe(1)
      destroyEntry(second)
      expect(getStylesheetRefCount(CSS_A)).toBe(0)
    })

    test('replaceEntry drops retired hrefs, keeps shared hrefs and adds new ones', () => {
      const el = node()
      const stale = registerEntry(el, envelope)
      const nextEnvelope = {
        ...envelope,
        buildId: 'b2',
        bootstrap: 'https://shop.example.com/_nf/b2/bootstrap.js',
        css: [CSS_A, CSS_C],
      } as IslandEnvelope
      const next = replaceEntry(stale, nextEnvelope)
      expect(getEntry(el)).toBe(next)
      expect(getStylesheetRefCount(CSS_A)).toBe(1)
      expect(getStylesheetRefCount(CSS_B)).toBe(0)
      expect(getStylesheetRefCount(CSS_C)).toBe(1)
      expect(headLinks().sort()).toEqual([CSS_A, CSS_C].sort())
      // The old root was torn down once.
      expect(stale.handle).toBeNull()
    })

    test('replaceEntry never releases an href a sibling still uses', () => {
      const el = node()
      const stale = registerEntry(el, envelope)
      registerEntry(node(), envelope)
      const nextEnvelope = {
        ...envelope,
        buildId: 'b2',
        bootstrap: 'https://shop.example.com/_nf/b2/bootstrap.js',
        css: [CSS_C],
      } as IslandEnvelope
      replaceEntry(stale, nextEnvelope)
      // A and B are retired by the first entry but kept by the sibling.
      expect(getStylesheetRefCount(CSS_A)).toBe(1)
      expect(getStylesheetRefCount(CSS_B)).toBe(1)
      expect(getStylesheetRefCount(CSS_C)).toBe(1)
      expect(headLinks().sort()).toEqual([CSS_A, CSS_B, CSS_C].sort())
    })

    test('the sweep releases stylesheets when the node left the document', () => {
      const el = node()
      const entry = registerEntry(el, envelope)
      el.remove()
      sweep()
      expect(getEntry(el)).toBeUndefined()
      expect(getStylesheetRefCount(CSS_A)).toBe(0)
      expect(getStylesheetRefCount(CSS_B)).toBe(0)
      expect(headLinks()).toEqual([])
      // Entry gone from live; nothing throws on a late destroy.
      destroyEntry(entry)
    })

    test('an entry with no stylesheets neither retains nor releases anything', () => {
      const el = node()
      const entry = registerEntry(el, { ...envelope, css: [] })
      expect(headLinks()).toEqual([])
      destroyEntry(entry)
      expect(getStylesheetRefCount(CSS_A)).toBe(0)
    })
  })
})
