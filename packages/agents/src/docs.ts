import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ERROR_CODES } from '@next-federation/sdk'
import type { NFErrorCode } from '@next-federation/sdk'

/** This package's `dist/` folder: the skill and the docs live under it. */
export const ASSETS_DIR: string = fileURLToPath(new URL('.', import.meta.url))
export const DOCS_DIR: string = join(ASSETS_DIR, 'docs')
export const SKILL_DIR: string = join(ASSETS_DIR, 'skills', 'next-federation')

/** This package's version, which matches the library release it documents. */
export function packageVersion(): string {
  const manifest = join(ASSETS_DIR, '..', 'package.json')
  return (JSON.parse(readFileSync(manifest, 'utf8')) as { version: string })
    .version
}

/** Every bundled docs page, as a path relative to the docs folder (`/` separators). */
export function listDocs(dir: string = DOCS_DIR): string[] {
  const out: string[] = []
  const walk = (current: string) => {
    for (const name of readdirSync(current).sort()) {
      const path = join(current, name)
      if (statSync(path).isDirectory()) walk(path)
      else if (/\.mdx?$/.test(name))
        out.push(relative(dir, path).split(sep).join('/'))
    }
  }
  walk(dir)
  return out
}

/** A docs page's text, or null for a path outside the docs folder or a missing page. */
export function readDoc(path: string, dir: string = DOCS_DIR): string | null {
  const root = resolve(dir)
  const target = resolve(root, path.replace(/^\/+/, ''))
  if (target !== root && !target.startsWith(root + sep)) return null
  if (!/\.mdx?$/.test(target)) return null
  try {
    return readFileSync(target, 'utf8')
  } catch {
    return null
  }
}

export type DocHit = {
  path: string
  title: string
  snippet: string
  score: number
}

const titleOf = (text: string, path: string): string =>
  /^title:\s*['"]?(.+?)['"]?\s*$/m.exec(text)?.[1] ??
  /^#\s+(.+)$/m.exec(text)?.[1] ??
  path

/**
 * Pages ranked by how often the query's words appear, a title match counting
 * more. Plain term matching: enough to find the right page among ~90.
 */
export function searchDocs(
  query: string,
  limit = 5,
  dir: string = DOCS_DIR
): DocHit[] {
  const terms = query
    .toLowerCase()
    .split(/[^a-z0-9@./:_-]+/)
    .filter((t) => t.length > 1)
  if (terms.length === 0) return []
  const hits: DocHit[] = []
  for (const path of listDocs(dir)) {
    const text = readDoc(path, dir) ?? ''
    const lower = text.toLowerCase()
    const title = titleOf(text, path)
    let score = 0
    for (const term of terms) {
      let at = lower.indexOf(term)
      while (at !== -1) {
        score++
        at = lower.indexOf(term, at + term.length)
      }
      if (title.toLowerCase().includes(term)) score += 10
      if (path.toLowerCase().includes(term)) score += 5
    }
    if (score === 0) continue
    const first = Math.max(0, lower.indexOf(terms[0]!))
    const snippet = text
      .slice(Math.max(0, first - 120), first + 240)
      .replace(/\s+/g, ' ')
      .trim()
    hits.push({ path, title, snippet, score })
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, limit)
}

/** An NF code's title and its docs page, or null for an unknown code. */
export function explainError(
  code: string,
  dir: string = DOCS_DIR
): {
  code: NFErrorCode
  title: string
  page: string
  text: string | null
} | null {
  const digits = /^\s*(?:NF)?-?\s*(\d{1,3})\s*$/i.exec(code)?.[1]
  if (!digits) return null
  const normalized = `NF-${digits.padStart(3, '0')}`
  const entry = ERROR_CODES[normalized as NFErrorCode]
  if (!entry) return null
  const page = `errors/${entry.slug}.md`
  return {
    code: normalized as NFErrorCode,
    title: entry.title,
    page,
    text: readDoc(page, dir),
  }
}
