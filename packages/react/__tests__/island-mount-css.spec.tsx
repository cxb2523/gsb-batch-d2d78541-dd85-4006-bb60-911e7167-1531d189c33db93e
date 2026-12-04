import { createServer } from 'node:http'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { act, StrictMode, startTransition } from 'react'
import { createRoot, hydrateRoot, type Root } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import type {
  IslandBootstrapModule,
  IslandEnvelope,
} from '@next-federation/protocol'
import { IslandMount } from '../src/island-mount.tsx'
import { getLiveIslandCount } from '../src/island-registry.ts'
import {
  getStylesheetRefCount,
  resetStylesheetRefs,
} from '../src/stylesheet-registry.ts'
;(
  globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true
// happy-dom 21 loads no stylesheets unless asked; these tests load their own
// trusted ones (data: URLs, a local server), as a browser would.
;(
  window as unknown as {
    happyDOM: { settings: { enableCSSFileLoading: boolean } }
  }
).happyDOM.settings.enableCSSFileLoading = true

const PLACEHOLDER = 'nfid-1a2b3c4d'
// React keeps the stylesheets it inserted per document, across tests, so every
// test gets new hrefs. `data:` URLs load in happy-dom without a network.
let run = 0
const sheet = (name: string) => `data:text/css,.${name}{color:red}/*${run}*/`
let SHOP_CSS: string
let ADS_CSS: string

function envelope(over: Partial<IslandEnvelope> = {}): IslandEnvelope {
  return {
    protocolVersion: 1,
    remote: 'shop',
    buildId: 'b1',
    mode: 'development',
    html: `<p id="${PLACEHOLDER}:r0:">cart v1</p>`,
    rscPayload: `0:["${PLACEHOLDER}:r0:","v1"]`,
    css: [SHOP_CSS],
    bootstrap: 'https://shop.example.com/_nf/b1/bootstrap.js',
    reactVersion: '19.3.1',
    idPlaceholder: PLACEHOLDER,
    ...over,
  }
}

// The bootstrap never resolves: these tests are about the stylesheets only.
const loadBootstrap = (): Promise<IslandBootstrapModule> =>
  new Promise(() => {})

// Two islands of one remote share a stylesheet; a third remote has its own.
function Page() {
  return (
    <main>
      <IslandMount envelope={envelope()} loadBootstrap={loadBootstrap} />
      <IslandMount envelope={envelope()} loadBootstrap={loadBootstrap} />
      <IslandMount
        envelope={envelope({
          remote: 'ads',
          buildId: 'b7',
          css: [ADS_CSS],
          bootstrap: 'https://ads.example.com/_nf/b7/bootstrap.js',
        })}
        loadBootstrap={loadBootstrap}
      />
    </main>
  )
}

const sheets = (scope: ParentNode) =>
  [...scope.querySelectorAll('link[rel="stylesheet"]')].map((l) => ({
    href: l.getAttribute('href'),
    precedence: l.getAttribute('data-precedence'),
  }))

let container: HTMLElement
let root: Root | null

beforeEach(() => {
  run++
  SHOP_CSS = sheet('shop')
  ADS_CSS = sheet('ads')
  resetStylesheetRefs()
  document.head.innerHTML = ''
  document.body.innerHTML = ''
  container = document.createElement('div')
  document.body.appendChild(container)
  root = null
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
})

test('server render: one stylesheet link per href, ahead of the island markup', () => {
  const html = renderToString(<Page />)
  const links = [...html.matchAll(/<link[^>]*>/g)].map((m) => m[0])
  expect(links).toEqual([
    `<link rel="stylesheet" href="${SHOP_CSS}" data-precedence="next-federation"/>`,
    `<link rel="stylesheet" href="${ADS_CSS}" data-precedence="next-federation"/>`,
  ])
  expect(html.indexOf(SHOP_CSS)).toBeLessThan(html.indexOf('cart v1'))
})

test('client render (SPA): the stylesheets go to <head>, each href once', async () => {
  root = createRoot(container)
  await act(async () => root!.render(<Page />))
  expect(sheets(document.head)).toEqual([
    { href: SHOP_CSS, precedence: 'next-federation' },
    { href: ADS_CSS, precedence: 'next-federation' },
  ])
  expect(sheets(container)).toEqual([])
  expect(container.querySelectorAll('[data-nf-root]')).toHaveLength(3)
})

test('a link the host already has is reused, not added again', async () => {
  const existing = document.createElement('link')
  existing.rel = 'stylesheet'
  existing.href = SHOP_CSS
  existing.dataset.precedence = 'next-federation'
  document.head.appendChild(existing)
  root = createRoot(container)
  await act(async () => root!.render(<Page />))
  expect(sheets(document).map((s) => s.href)).toEqual([SHOP_CSS, ADS_CSS])
  expect(document.head.firstElementChild).toBe(existing)
})

test('hydration (Pages Router): server links are adopted, no recoverable error', async () => {
  container.innerHTML = renderToString(<Page />)
  const errors: unknown[] = []
  await act(async () => {
    root = hydrateRoot(container, <Page />, {
      onRecoverableError: (error) => errors.push(error),
    })
  })
  expect(errors).toEqual([])
  // React 19 moves each server link into <head>: exactly one managed link
  // per unique href document-wide, carrying the reference counts.
  expect(
    sheets(document)
      .map((s) => s.href)
      .sort()
  ).toEqual([SHOP_CSS, ADS_CSS].sort())
  expect(
    sheets(document.head)
      .map((s) => s.href)
      .sort()
  ).toEqual([SHOP_CSS, ADS_CSS].sort())
  for (const href of [SHOP_CSS, ADS_CSS]) {
    const head = document.head.querySelector<HTMLLinkElement>(
      `link[rel="stylesheet"][href="${href}"]`
    )
    expect(head?.getAttribute('data-nf-css')).toBe('')
  }
  expect(getStylesheetRefCount(SHOP_CSS)).toBe(2)
  expect(getStylesheetRefCount(ADS_CSS)).toBe(1)
  expect(container.querySelectorAll('[data-nf-root]')).toHaveLength(3)
})

test('a redeploy swaps the head link: the old build-only href leaves, the new one arrives', async () => {
  const B2_CSS = sheet('shop-b2')
  root = createRoot(container)
  await act(async () =>
    root!.render(
      <IslandMount envelope={envelope()} loadBootstrap={loadBootstrap} />
    )
  )
  expect(sheets(document.head).map((s) => s.href)).toEqual([SHOP_CSS])
  await act(async () =>
    root!.render(
      <IslandMount
        envelope={envelope({
          buildId: 'b2',
          css: [B2_CSS],
          bootstrap: 'https://shop.example.com/_nf/b2/bootstrap.js',
        })}
        loadBootstrap={loadBootstrap}
      />
    )
  )
  // The old build no longer references SHOP_CSS: its link is removed instead
  // of lingering for the page's lifetime.
  expect(sheets(document.head).map((s) => s.href)).toEqual([B2_CSS])
})

test('a redeploy keeps an href the new build still references (no refetch churn)', async () => {
  const B2_CSS = sheet('shop-b2')
  root = createRoot(container)
  await act(async () =>
    root!.render(
      <IslandMount envelope={envelope()} loadBootstrap={loadBootstrap} />
    )
  )
  const [shared] = document.head.querySelectorAll<HTMLLinkElement>(
    `link[href="${SHOP_CSS}"]`
  )
  await act(async () =>
    root!.render(
      <IslandMount
        envelope={envelope({
          buildId: 'b2',
          css: [SHOP_CSS, B2_CSS],
          bootstrap: 'https://shop.example.com/_nf/b2/bootstrap.js',
        })}
        loadBootstrap={loadBootstrap}
      />
    )
  )
  expect(sheets(document.head).map((s) => s.href)).toEqual([SHOP_CSS, B2_CSS])
  // The same element stayed in place: React did not remove/re-insert it.
  expect(
    document.head.querySelector<HTMLLinkElement>(`link[href="${SHOP_CSS}"]`)
  ).toBe(shared)
})

test('unmounting the last user removes the head link; a shared href survives', async () => {
  function Page({ showFirst }: { showFirst: boolean }) {
    return (
      <main>
        {showFirst ? (
          <IslandMount envelope={envelope()} loadBootstrap={loadBootstrap} />
        ) : null}
        <IslandMount
          envelope={envelope({ remote: 'cart' })}
          loadBootstrap={loadBootstrap}
        />
        <IslandMount
          envelope={envelope({
            remote: 'ads',
            buildId: 'b7',
            css: [ADS_CSS],
            bootstrap: 'https://ads.example.com/_nf/b7/bootstrap.js',
          })}
          loadBootstrap={loadBootstrap}
        />
      </main>
    )
  }
  root = createRoot(container)
  await act(async () => root!.render(<Page showFirst />))
  expect(
    sheets(document.head)
      .map((s) => s.href)
      .sort()
  ).toEqual([ADS_CSS, SHOP_CSS].sort())
  // One of the two SHOP_CSS users unmounts: the shared href stays.
  await act(async () => root!.render(<Page showFirst={false} />))
  expect(sheets(document.head).map((s) => s.href)).toEqual([SHOP_CSS, ADS_CSS])
  // The last SHOP_CSS user unmounts: nothing remains once the deferred
  // registry teardown (a one-task delay, by design) runs.
  await act(async () => root!.render(null))
  await act(async () => new Promise((r) => setTimeout(r, 5)))
  expect(sheets(document.head).map((s) => s.href)).toEqual([])
})

test('StrictMode mount/unmount keeps one link per href and removes it on teardown', async () => {
  root = createRoot(container)
  await act(async () =>
    root!.render(
      <StrictMode>
        <IslandMount envelope={envelope()} loadBootstrap={loadBootstrap} />
      </StrictMode>
    )
  )
  const hrefs = sheets(document.head).map((s) => s.href)
  expect(hrefs).toEqual([SHOP_CSS])
  await act(async () => root!.unmount())
  root = null
  await act(async () => new Promise((r) => setTimeout(r, 5)))
  expect(sheets(document.head)).toEqual([])
})

test('a node detached without an effect cleanup is reclaimed by the sweep with its stylesheets', async () => {
  root = createRoot(container)
  await act(async () =>
    root!.render(
      <IslandMount envelope={envelope()} loadBootstrap={loadBootstrap} />
    )
  )
  expect(getStylesheetRefCount(SHOP_CSS)).toBe(1)
  // Remove the container behind React's back, as a hidden <Activity> teardown
  // can: no effect cleanup runs, only the registry sweep notices it.
  container.remove()
  await act(async () => {
    getLiveIslandCount()
  })
  expect(getStylesheetRefCount(SHOP_CSS)).toBe(0)
  expect(sheets(document.head)).toEqual([])
})

test('duplicate hrefs in one envelope render one link, without a duplicate-key warning', async () => {
  const error = rs.spyOn(console, 'error').mockImplementation(() => {})
  try {
    const twice = envelope({ css: [SHOP_CSS, SHOP_CSS, ADS_CSS] })
    const html = renderToString(
      <IslandMount envelope={twice} loadBootstrap={loadBootstrap} />
    )
    expect(html.split(SHOP_CSS).length - 1).toBe(1)
    root = createRoot(container)
    await act(async () =>
      root!.render(
        <IslandMount envelope={twice} loadBootstrap={loadBootstrap} />
      )
    )
    expect(sheets(document.head).map((s) => s.href)).toEqual([
      SHOP_CSS,
      ADS_CSS,
    ])
    expect(
      error.mock.calls.filter((c) => /same key/i.test(String(c[0])))
    ).toEqual([])
  } finally {
    error.mockRestore()
  }
})

describe('a stylesheet that never loads', () => {
  let server: Server
  let stalled: string
  beforeAll(async () => {
    // Accepts the request and never answers it.
    server = createServer(() => {})
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    stalled = `http://127.0.0.1:${(server.address() as AddressInfo).port}/s.css`
  })
  afterAll(async () => {
    server.closeAllConnections()
    await new Promise((r) => server.close(r))
  })

  test('does not hold a client-side mount (a navigation transition) from committing', async () => {
    root = createRoot(container)
    await act(async () =>
      startTransition(() =>
        root!.render(
          <IslandMount
            envelope={envelope({ css: [`${stalled}?${run}`] })}
            loadBootstrap={loadBootstrap}
          />
        )
      )
    )
    expect(container.querySelectorAll('[data-nf-root]')).toHaveLength(1)
    // Still one stylesheet in <head>, in the island precedence group.
    expect(sheets(document.head)).toEqual([
      { href: `${stalled}?${run}`, precedence: 'next-federation' },
    ])
  })
})
