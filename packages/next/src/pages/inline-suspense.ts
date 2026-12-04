// React 19.2+ outlines a finished Suspense boundary of over 500 bytes once the
// response passes React's `progressiveChunkSize`: its fallback stays in place
// and its content follows in `<div hidden id="S:…">`, moved in by an inline
// `$RC` script. A remote component always has its own boundary, so on a large
// page its server HTML is invisible without JavaScript (vercel/next.js#91806).
// The Pages Router renders the whole page before sending it, so this does on
// the server what that script does in the browser. Anything it does not
// recognize leaves the HTML unchanged. Plain index scans only: page HTML
// carries user content, so no backtracking regular expression runs on it.

const TIMER = 'requestAnimationFrame(function(){$RT=performance.now()});'
const RUNTIME = '$RB=[];$RV=function'
const PLACEHOLDER = '<!--$?--><template id="'
const SEGMENT = '<div hidden id="'
const MARKERS = new Set(['$', '$?', '$~', '$!', '&'])

type Reveal = { boundary: string; segment: string; start: number; end: number }
type Edit = { start: number; end: number; from?: number; to?: number }

/** `$RC("<boundary>","<segment>")` and an optional `;`, the whole of `call`. */
function parseCall(call: string): { boundary: string; segment: string } | null {
  if (!call.startsWith('$RC("')) return null
  const trimmed = call.endsWith(';') ? call.slice(0, -1) : call
  if (!trimmed.endsWith('")')) return null
  const ids = trimmed.slice(5, -2).split('","')
  if (ids.length !== 2 || ids.some((id) => !id || /["<>]/.test(id))) {
    return null
  }
  return { boundary: ids[0]!, segment: ids[1]! }
}

/** A script of React's reveal runtime: the timer, or one `$RC` call. */
function readReveal(body: string): Reveal | 'timer' | null {
  if (body === TIMER) return 'timer'
  const at = body.indexOf('$RC("')
  if (at < 0) return null
  const runtime = body.slice(0, at)
  if (
    runtime !== '' &&
    !(
      runtime.startsWith(RUNTIME) &&
      runtime.includes('$RC=function') &&
      !/\$R[A-Z]\(/.test(runtime)
    )
  ) {
    return null
  }
  const ids = parseCall(body.slice(at))
  return ids && { ...ids, start: 0, end: 0 }
}

/** Positions of `<marker><id>"` in `html`, by id. */
function index(html: string, marker: string): Map<string, number> {
  const found = new Map<string, number>()
  for (
    let at = html.indexOf(marker);
    at >= 0;
    at = html.indexOf(marker, at + 1)
  ) {
    const idEnd = html.indexOf('"', at + marker.length)
    if (idEnd < 0) break
    const id = html.slice(at + marker.length, idEnd)
    found.set(id, found.has(id) ? -1 : at)
  }
  return found
}

/** Index of the `<!--/$-->` that closes the boundary opened before `from`. */
function boundaryEnd(html: string, from: number): number {
  let depth = 0
  for (
    let at = html.indexOf('<!--', from);
    at >= 0;
    at = html.indexOf('<!--', at + 4)
  ) {
    const close = html.indexOf('-->', at + 4)
    if (close < 0) return -1
    const data = html.slice(at + 4, close)
    if (data === '/$' || data === '/&') {
      if (depth === 0) return at
      depth--
    } else if (MARKERS.has(data)) {
      depth++
    }
  }
  return -1
}

/**
 * Pages Router: moves the content of finished Suspense boundaries that React
 * held back in hidden segments into place, and drops React's reveal scripts,
 * so the page shows without JavaScript and hydrates as after the reveal. Use
 * it on the `html` of `Document.getInitialProps` in `pages/_document`.
 */
export function inlineSuspenseBoundaries(html: string): string {
  if (!html.includes(SEGMENT) || !html.includes('$RC("')) return html
  const edits: Edit[] = []
  const reveals: Reveal[] = []
  for (let start = html.indexOf('<script'); start >= 0; ) {
    const open = html.indexOf('>', start)
    const close = open < 0 ? -1 : html.indexOf('</script>', open)
    if (close < 0) break
    const end = close + '</script>'.length
    const attrs = html.slice(start + '<script'.length, open)
    const body = html.slice(open + 1, close)
    if (/\$R[A-Z]/.test(body)) {
      const reveal =
        attrs === '' || /^ nonce="[^"]*"$/.test(attrs) ? readReveal(body) : null
      // A script of React's runtime this does not know: leave the page as is.
      if (!reveal) return html
      edits.push({ start, end })
      if (reveal !== 'timer') reveals.push({ ...reveal, start, end })
    }
    start = html.indexOf('<script', end)
  }
  if (reveals.length === 0) return html

  const segments = index(html, SEGMENT)
  const placeholders = index(html, PLACEHOLDER)
  for (const { boundary, segment, start } of reveals) {
    const segmentAt = segments.get(segment) ?? -1
    const at = placeholders.get(boundary) ?? -1
    const open = `${SEGMENT}${segment}">`
    const placeholder = `${PLACEHOLDER}${boundary}"></template>`
    // React writes each segment just before the script that reveals it.
    if (
      segmentAt < 0 ||
      at < 0 ||
      segmentAt > start ||
      !html.startsWith(open, segmentAt) ||
      !html.startsWith('</div>', start - '</div>'.length) ||
      !html.startsWith(placeholder, at)
    ) {
      return html
    }
    const end = boundaryEnd(html, at + placeholder.length)
    if (end < 0) return html
    edits.push({ start: segmentAt, end: start })
    edits.push({
      start: at,
      end,
      from: segmentAt + open.length,
      to: start - '</div>'.length,
    })
  }
  edits.sort((a, b) => a.start - b.start)
  // Edits must nest or stay apart; a partial overlap is not React's output.
  for (let i = 0; i < edits.length; i++) {
    for (let j = i + 1; j < edits.length; j++) {
      if (edits[j]!.start >= edits[i]!.end) break
      if (edits[j]!.end > edits[i]!.end) return html
    }
  }

  // Copies html[from, to), skipping removed ranges and filling each
  // placeholder with its segment's content (which may hold placeholders too).
  const copy = (from: number, to: number, depth: number): string | null => {
    if (depth > reveals.length) return null
    let out = ''
    let pos = from
    for (const edit of edits) {
      if (edit.start < pos || edit.end > to) continue
      out += html.slice(pos, edit.start)
      if (edit.from !== undefined) {
        const content = copy(edit.from, edit.to!, depth + 1)
        if (content === null) return null
        out += `<!--$-->${content}`
      }
      pos = edit.end
    }
    return out + html.slice(pos, to)
  }
  return copy(0, html.length, 0) ?? html
}
