/**
 * Reference-counted lifecycle for island stylesheets.
 *
 * An island entry retains every stylesheet its envelope references while it
 * is registered; the last entry to release an href removes its `<link>` from
 * the document. One href shared by several islands therefore maps to one link
 * for as long as any of them is mounted, and a redeploy drops the
 * stylesheets the new build no longer references while keeping the ones it
 * still uses.
 *
 * The bookkeeping lives here, next to the island registry it mirrors, rather
 * than inside React: the same counts must hold across the React 18 and React
 * 19 renderers, the server and the client, and StrictMode's repeated effects.
 * React 19's own resource cache (`ReactDOM.preinit`) has no release API, so
 * island stylesheets are managed as plain links on every version. On
 * hydration the server HTML already carries the link inline (ahead of the
 * island markup). Retaining an href adopts that link as the single head
 * copy: on React 19 it is moved into `<head>` before hydration commits,
 * which React reconciles without a mismatch or a duplicate node; on React
 * 18 the inline node has to stay where it is hydrated, so a head copy is
 * added instead (the browser dedupes the stylesheet fetch for the shared
 * href) and is removed again once the last user leaves.
 */

import { supportsResources } from './react-compat.ts'

const PRECEDENCE = 'next-federation'
const MANAGED_ATTR = 'data-nf-css'

/** href -> number of registered island entries referencing it. */
const refs = new Map<string, number>()

function selector(href: string): string {
  // Escape backslashes and quotes for an attribute selector.
  const value = href.replaceAll('\\', '\\\\').replaceAll('"', '\\"')
  return `link[rel="stylesheet"][href="${value}"]`
}

function isManaged(link: Element): boolean {
  return link.hasAttribute(MANAGED_ATTR)
}

/**
 * Marks a link as managed and gives it the island precedence group unless
 * the host already gave it one.
 */
function mark(link: HTMLLinkElement): void {
  link.setAttribute(MANAGED_ATTR, '')
  if (!link.hasAttribute('data-precedence')) {
    link.setAttribute('data-precedence', PRECEDENCE)
  }
}

/**
 * Adds one reference to each href. Idempotent per call: the same href listed
 * twice in one envelope counts once, matching the single link the renderer
 * emits for duplicate hrefs. A head link the host already provided for the
 * href is adopted instead of duplicated; an inline link the server rendered
 * ahead of the island is moved into `<head>` on React 19 and cloned there on
 * React 18, so each hydrated island keeps exactly one managed link per href.
 */
export function retainStylesheets(hrefs: readonly string[]): void {
  if (typeof document === 'undefined') return
  for (const href of new Set(hrefs)) {
    const count = refs.get(href) ?? 0
    refs.set(href, count + 1)
    if (count !== 0) continue
    const headLink = document.head.querySelector<HTMLLinkElement>(
      selector(href)
    )
    if (headLink) {
      mark(headLink)
      continue
    }
    // No head link yet. An inline link the server rendered ahead of the
    // island becomes the single head copy: React 19 reconciles the moved
    // node without a mismatch, while React 18 has to hydrate the inline
    // node in place and gets a cloned head copy instead.
    const inline = document.querySelector<HTMLLinkElement>(selector(href))
    if (inline && inline.parentElement !== document.head) {
      const link = supportsResources()
        ? inline
        : (inline.cloneNode(false) as HTMLLinkElement)
      mark(link)
      document.head.appendChild(link)
      continue
    }
    const link = document.createElement('link')
    link.setAttribute('rel', 'stylesheet')
    link.setAttribute('href', href)
    link.setAttribute('data-precedence', PRECEDENCE)
    mark(link)
    document.head.appendChild(link)
  }
}

/**
 * Drops one reference to each href and removes its managed link once the
 * count reaches zero. Releasing an href that was never retained, or one
 * already at zero, is a no-op so duplicate destroys cannot make the counts
 * drift. Links the host owns without the managed marker are never removed.
 */
export function releaseStylesheets(hrefs: readonly string[]): void {
  if (typeof document === 'undefined') return
  for (const href of new Set(hrefs)) {
    const count = refs.get(href)
    if (!count) continue
    if (count > 1) {
      refs.set(href, count - 1)
      continue
    }
    refs.delete(href)
    for (const link of document.querySelectorAll<HTMLLinkElement>(
      selector(href)
    )) {
      if (isManaged(link)) link.remove()
    }
  }
}

/** Number of entries currently retaining `href`; zero when it is untracked. */
export function getStylesheetRefCount(href: string): number {
  return refs.get(href) ?? 0
}

/** Test seam: forget every count and managed link (between test cases). */
export function resetStylesheetRefs(): void {
  refs.clear()
  if (typeof document !== 'undefined') {
    for (const link of document.querySelectorAll(`link[${MANAGED_ATTR}]`)) {
      link.remove()
    }
  }
}
