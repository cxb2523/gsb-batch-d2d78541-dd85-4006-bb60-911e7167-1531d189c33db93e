import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { isNFError } from '@next-federation/sdk'
import { assertPagesDocumentInlines } from '../src/pages-document-check.ts'

let dir = ''
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'nf-doc-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function write(path: string, text: string) {
  mkdirSync(dirname(join(dir, path)), { recursive: true })
  writeFileSync(join(dir, path), text)
}

function project(react: string, document?: string) {
  write('package.json', '{}')
  write('node_modules/react/package.json', JSON.stringify({ version: react }))
  write(
    'lib/Navigation.tsx',
    "import { createRemoteComponent } from '@next-federation/next/pages/components'\n"
  )
  write('pages/index.tsx', 'export default function Page() { return null }\n')
  if (document !== undefined) write('pages/_document.tsx', document)
}

const code = (fn: () => void): string | null => {
  try {
    fn()
    return null
  } catch (error) {
    return isNFError(error) ? error.code : String(error)
  }
}

test('a Pages host that renders remote components and has no _document fails with NF-044', () => {
  project('19.3.1')
  expect(code(() => assertPagesDocumentInlines(dir))).toBe('NF-044')
})

test('a _document that does not call inlineSuspenseBoundaries fails; one that does passes', () => {
  project('19.2.0', 'export { default } from "next/document"\n')
  expect(code(() => assertPagesDocumentInlines(dir))).toBe('NF-044')
  write(
    'pages/_document.tsx',
    "import { inlineSuspenseBoundaries } from '@next-federation/next/pages/server'\n"
  )
  expect(code(() => assertPagesDocumentInlines(dir))).toBeNull()
})

test('no check for React 18 or 19.1, a host without remote components, or without pages/', () => {
  project('18.3.1')
  expect(code(() => assertPagesDocumentInlines(dir))).toBeNull()
  project('19.1.1')
  expect(code(() => assertPagesDocumentInlines(dir))).toBeNull()
  project('19.3.1')
  rmSync(join(dir, 'lib'), { recursive: true })
  expect(code(() => assertPagesDocumentInlines(dir))).toBeNull()
  rmSync(join(dir, 'pages'), { recursive: true })
  expect(code(() => assertPagesDocumentInlines(dir))).toBeNull()
})

test('imports under node_modules or a build folder do not count', () => {
  project('19.3.1')
  rmSync(join(dir, 'lib'), { recursive: true })
  write(
    'node_modules/x/index.js',
    "require('@next-federation/next/pages/components')\n"
  )
  write('.next/server/a.js', "'@next-federation/next/pages/components'\n")
  expect(code(() => assertPagesDocumentInlines(dir))).toBeNull()
})
