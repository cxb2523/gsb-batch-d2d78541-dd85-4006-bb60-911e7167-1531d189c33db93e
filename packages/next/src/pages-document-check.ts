import { readdirSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { NFError } from '@next-federation/sdk'

const PAGES_COMPONENTS = '@next-federation/next/pages/components'
const HELPER = 'inlineSuspenseBoundaries'
const SOURCE = /\.(?:[cm]?[jt]sx?)$/
const SKIP = new Set([
  'node_modules',
  'dist',
  'out',
  'build',
  'coverage',
  'public',
])
// shortcut: a project with more source files than this is not scanned (no
// check), upgrade to a bundler hook if a host this large needs the check.
const MAX_FILES = 20_000

/** The React installed for `dir`: [major, minor], or null when unknown. */
function reactVersion(dir: string): [number, number] | null {
  try {
    const load = createRequire(join(dir, 'package.json'))
    const { version } = load('react/package.json') as { version?: unknown }
    if (typeof version !== 'string') return null
    const [major, minor] = version.split('.').map((n) => Number.parseInt(n, 10))
    return Number.isNaN(major) || Number.isNaN(minor) ? null : [major!, minor!]
  } catch {
    return null
  }
}

/** True when a source file under `dir` imports the Pages Router components entry. */
function importsPagesComponents(dir: string): boolean {
  const stack = [dir]
  let files = 0
  while (stack.length > 0) {
    const current = stack.pop()!
    let entries: string[]
    try {
      entries = readdirSync(current)
    } catch {
      continue
    }
    for (const name of entries) {
      if (name.startsWith('.') || SKIP.has(name)) continue
      const path = join(current, name)
      let stat
      try {
        stat = statSync(path)
      } catch {
        continue
      }
      if (stat.isDirectory()) {
        stack.push(path)
      } else if (SOURCE.test(name) && stat.size < 1_000_000) {
        if (++files > MAX_FILES) return false
        if (readFileSync(path, 'utf8').includes(PAGES_COMPONENTS)) return true
      }
    }
  }
  return false
}

/**
 * A Pages Router host that server-renders remote components must keep them
 * visible without JavaScript: React 19.2 and later can send a finished
 * Suspense boundary hidden, revealed by an inline script, and the Pages
 * Router does not prevent it. `pages/_document` must pass its HTML through
 * `inlineSuspenseBoundaries`. Throws NF-044 when a host that imports the
 * Pages Router components entry does not.
 */
export function assertPagesDocumentInlines(projectDir: string): void {
  const pagesDir = ['pages', join('src', 'pages')]
    .map((p) => join(projectDir, p))
    .find((p) => {
      try {
        return statSync(p).isDirectory()
      } catch {
        return false
      }
    })
  if (!pagesDir) return
  const react = reactVersion(projectDir)
  // React 18 and 19.0-19.1 never outline a finished boundary.
  if (react && (react[0] < 19 || (react[0] === 19 && react[1] < 2))) return
  if (!importsPagesComponents(projectDir)) return
  const document = ['tsx', 'ts', 'jsx', 'js', 'mts', 'mjs']
    .map((ext) => join(pagesDir, `_document.${ext}`))
    .find((p) => {
      try {
        return statSync(p).isFile()
      } catch {
        return false
      }
    })
  if (document && readFileSync(document, 'utf8').includes(HELPER)) return
  throw new NFError(
    'NF-044',
    `${document ?? join(pagesDir, '_document.tsx')} ${document ? 'does not call' : 'is missing; it must call'} ${HELPER} from @next-federation/next/pages/server. This host server-renders remote components in the Pages Router (it imports ${PAGES_COMPONENTS}), and without it React can send them hidden until JavaScript runs. Pass withNextFederation(config, { pagesDocumentCheck: false }) only if no page server-renders one.`
  )
}
