// Pages Router: the server-side reveal of Suspense boundaries React outlines
// (React 19.2+, a finished boundary over 500 bytes on a page over
// `progressiveChunkSize`). Rendered as Next's Pages Router does: wait for
// allReady, then send the whole document.
import { Suspense, act } from 'react'
import type { ReactNode } from 'react'
import { hydrateRoot } from 'react-dom/client'
import { renderToReadableStream } from 'react-dom/server'
import { inlineSuspenseBoundaries } from '../src/pages/inline-suspense.ts'
;(
  globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const Nav = ({ id, css = false }: { id: string; css?: boolean }) => (
  <nav id={id}>
    {css ? (
      <link rel="stylesheet" href={`/${id}.css`} precedence="nf-test" />
    ) : null}
    {Array.from({ length: 30 }, (_, i) => (
      <a key={i} href={`/${id}-${i}`}>
        {id} {i}
      </a>
    ))}
  </nav>
)

const fallback = (name: string) => <i className="fallback">loading {name}</i>

function Page({ nested = false }: { nested?: boolean }) {
  return (
    <>
      <Suspense fallback={fallback('header')}>
        <Nav id="header" css />
        {nested ? (
          <>
            {/* Over 12.8 kB before the inner boundary: React holds it back too. */}
            <p>{'header text '.repeat(1200)}</p>
            <Suspense fallback={fallback('menu')}>
              <Nav id="menu" />
            </Suspense>
          </>
        ) : null}
      </Suspense>
      <Suspense fallback={fallback('small')}>
        <b>small</b>
      </Suspense>
      <main>{'page text '.repeat(2000)}</main>
      <Suspense fallback={fallback('footer')}>
        <Nav id="footer" />
      </Suspense>
    </>
  )
}

async function pagesHtml(children: ReactNode): Promise<string> {
  const stream = await renderToReadableStream(<div id="__next">{children}</div>)
  await stream.allReady
  return new Response(stream).text()
}

async function hydrate(html: string, children: ReactNode) {
  const container = document.createElement('div')
  container.innerHTML = html
  document.body.appendChild(container)
  const recoverable: unknown[] = []
  await act(async () => {
    hydrateRoot(container.querySelector('#__next')!, children, {
      onRecoverableError: (error) => recoverable.push(error),
    })
  })
  return { container, recoverable }
}

test('React outlines the large boundaries of this page (the case the helper fixes)', async () => {
  const html = await pagesHtml(<Page />)
  expect(html).toContain('<div hidden id="S:')
  expect(html).toContain('$RC("')
})

test('moves each held-back boundary into place, drops the reveal scripts, and hydrates', async () => {
  const html = inlineSuspenseBoundaries(await pagesHtml(<Page />))
  expect(html).not.toContain('<div hidden id="S:')
  expect(html).not.toContain('<template id="B:')
  expect(html).not.toContain('$RC')
  expect(html).not.toContain('class="fallback"')
  const header = html.indexOf('href="/header-29"')
  const main = html.indexOf('<main>')
  const footer = html.indexOf('href="/footer-29"')
  expect(header).toBeGreaterThan(0)
  expect(header).toBeLessThan(main)
  expect(footer).toBeGreaterThan(main)

  const { container, recoverable } = await hydrate(html, <Page />)
  expect(recoverable).toEqual([])
  expect(container.querySelectorAll('#header a')).toHaveLength(30)
  expect(container.querySelectorAll('#footer a')).toHaveLength(30)
  expect(container.querySelector('.fallback')).toBeNull()
  container.remove()
})

test('a boundary held back inside another one is moved into place too', async () => {
  const raw = await pagesHtml(<Page nested />)
  // React held the menu back inside the header's hidden segment.
  const segment = raw.indexOf('<div hidden id="S:')
  const inner = raw.indexOf('<template id="B:', segment)
  expect(segment).toBeGreaterThan(0)
  expect(inner).toBeGreaterThan(segment)
  expect(inner).toBeLessThan(raw.indexOf('</div><script>', segment))

  const html = inlineSuspenseBoundaries(raw)
  expect(html).not.toContain('<div hidden id="S:')
  expect(html).not.toContain('<template id="B:')
  expect(html).not.toContain('class="fallback"')
  expect(html.indexOf('href="/menu-29"')).toBeLessThan(html.indexOf('<main>'))

  const { container, recoverable } = await hydrate(html, <Page nested />)
  expect(recoverable).toEqual([])
  expect(container.querySelectorAll('#menu a')).toHaveLength(30)
  container.remove()
})

test('leaves the HTML unchanged when a script of React it does not know is there', async () => {
  const html = (await pagesHtml(<Page />)).replace(
    '$RC("B:1","S:1")',
    '$RX("B:1","S:1")'
  )
  expect(inlineSuspenseBoundaries(html)).toBe(html)
})

test('leaves a page React did not outline unchanged', async () => {
  const html = await pagesHtml(
    <Suspense fallback={fallback('small')}>
      <b>small</b>
    </Suspense>
  )
  expect(inlineSuspenseBoundaries(html)).toBe(html)
})

test('stays fast and leaves crafted HTML unchanged', () => {
  const crafted = [
    `<div hidden id="S:0">x</div>${'<script>a'.repeat(50_000)}$RC("`,
    `<div hidden id="S:0"></div><script>${'$RC("!","!");'.repeat(50_000)}</script>`,
    `<div hidden id="S:0"></div><script>$RC("${'!","!")$RC("'.repeat(50_000)}</script>`,
  ]
  const started = performance.now()
  for (const html of crafted) expect(inlineSuspenseBoundaries(html)).toBe(html)
  expect(performance.now() - started).toBeLessThan(1_000)
})
