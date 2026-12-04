import { execFileSync, spawn } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createDescriptorFile } from '@next-federation/server/node'
import { explainError, readDoc, searchDocs } from '../src/docs.ts'
import { runDoctor } from '../src/doctor.ts'

const pkg = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const repo = resolve(pkg, '../..')
const REPO_DOCS = join(repo, 'docs')
const CLI = join(pkg, 'dist', 'cli.js')

let dir = ''
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'nf-agents-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function write(path: string, text: string) {
  mkdirSync(dirname(join(dir, path)), { recursive: true })
  writeFileSync(join(dir, path), text)
}

const pkgJson = (deps: Record<string, string>) =>
  write('package.json', JSON.stringify({ dependencies: deps }))

const installed = (name: string, version: string) =>
  write(`node_modules/${name}/package.json`, JSON.stringify({ name, version }))

const ids = async () =>
  (await runDoctor(dir)).map((f) => `${f.severity}:${f.id}`)

const privateJwk = () => {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  return privateKey.export({ format: 'jwk' }) as Record<string, string>
}

describe('docs', () => {
  test('search ranks the page about the query first; reads stay inside the docs', () => {
    const [hit] = searchDocs('fail closed strict', 3, REPO_DOCS)
    expect(hit?.path).toBe('guides/remote-components/strict-descriptor.mdx')
    expect(readDoc('../package.json', REPO_DOCS)).toBeNull()
    expect(readDoc('/etc/passwd', REPO_DOCS)).toBeNull()
    expect(readDoc('errors/index.mdx', REPO_DOCS)).toContain('NF-044')
  })

  test('explainError accepts NF-044, nf044 and 44, and returns the page', () => {
    for (const code of ['NF-044', 'nf044', '44']) {
      expect(explainError(code, REPO_DOCS)).toMatchObject({
        code: 'NF-044',
        page: 'errors/pages-document-not-inlining.md',
        text: expect.stringContaining('inlineSuspenseBoundaries'),
      })
    }
    expect(explainError('NF-999', REPO_DOCS)).toBeNull()
  })
})

describe('nf-doctor', () => {
  test('a Next host without withNextFederation is an error; with it, clean', async () => {
    pkgJson({ '@next-federation/next': '0.5.0' })
    write('next.config.ts', 'export default {}\n')
    expect(await ids()).toContain('error:next-config-wrapper')
    write(
      'next.config.ts',
      "import { withNextFederation } from '@next-federation/next/config'\nexport default withNextFederation({})\n"
    )
    expect(await ids()).not.toContain('error:next-config-wrapper')
  })

  test('the Pages Router _document check runs from the project install (NF-044)', async () => {
    pkgJson({ '@next-federation/next': '0.5.0' })
    write(
      'next.config.ts',
      "import { withNextFederation } from '@next-federation/next/config'\nexport default withNextFederation({})\n"
    )
    mkdirSync(join(dir, 'node_modules/@next-federation'), { recursive: true })
    symlinkSync(
      join(repo, 'packages/next'),
      join(dir, 'node_modules/@next-federation/next')
    )
    installed('react', '19.3.1')
    write('pages/index.tsx', 'export default () => null\n')
    write(
      'lib/Header.tsx',
      "import { createRemoteComponent } from '@next-federation/next/pages/components'\n"
    )
    expect(await ids()).toContain('error:pages-document')
    write(
      'pages/_document.tsx',
      "import { inlineSuspenseBoundaries } from '@next-federation/next/pages/server'\n"
    )
    expect(await ids()).not.toContain('error:pages-document')
  })

  test('different @next-federation versions are an error', async () => {
    pkgJson({ '@next-federation/core': '*', '@next-federation/react': '*' })
    installed('@next-federation/core', '0.5.0')
    installed('@next-federation/react', '0.4.0')
    expect(await ids()).toContain('error:versions-mismatch')
  })

  test('risky config: unsafe-dev, plain http, an unverified SPA fetch, no trust policy, no failure policy', async () => {
    pkgJson({ '@next-federation/react': '0.5.0' })
    write(
      'src/federation.ts',
      `defineFederation({ allowInsecureHttp: true, remotes: { nav: { origin: 'x', components: { descriptor: 'y' } } } })
const dev = { ssr: { integrity: 'unsafe-dev' } }
await fetchDescriptorInBrowser(url)
`
    )
    expect(await ids()).toEqual(
      expect.arrayContaining([
        'warn:unsafe-dev',
        'warn:insecure-http',
        'warn:unverified-spa-descriptor',
        'warn:no-trust-policy',
        'info:failure-policy',
      ])
    )
  })

  test('private keys: in a browser env variable, in a host, or committed to git', async () => {
    pkgJson({ '@next-federation/next': '0.5.0' })
    write(
      'next.config.ts',
      'import { withNextFederation } from "x"\nwithNextFederation({})\n'
    )
    const jwk = JSON.stringify(privateJwk())
    write(
      '.env.local',
      `NEXT_PUBLIC_NAV_KEY='${jwk}'\nNF_COMPONENTS_SIGNING_KEY='${jwk}'\n`
    )
    expect(await ids()).toEqual(
      expect.arrayContaining([
        'error:public-private-key',
        'error:host-signing-key',
      ])
    )
    write('keys/signing.json', jwk)
    execFileSync('git', ['init', '-q'], { cwd: dir })
    execFileSync('git', ['add', 'keys/signing.json'], { cwd: dir })
    expect(await ids()).toContain('error:committed-private-key')
  })
})

describe('nf-agents init (CLI)', () => {
  test('writes the skill, AGENTS.md and MCP configs; a second run replaces only its own block', () => {
    write('AGENTS.md', '# Team rules\n\nUse pnpm.\n')
    write(
      '.vscode/mcp.json',
      JSON.stringify({ servers: { other: { command: 'x' } } })
    )
    mkdirSync(join(dir, '.cursor'))
    const run = () =>
      execFileSync('node', [CLI, 'init', '--dir', dir], { encoding: 'utf8' })
    run()
    run()
    const version = (
      JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8')) as {
        version: string
      }
    ).version
    for (const base of ['.github', '.claude', '.agents']) {
      const skill = readFileSync(
        join(dir, base, 'skills/next-federation/SKILL.md'),
        'utf8'
      )
      expect(skill).toContain(`version: '${version}'`)
      expect(
        existsSync(
          join(dir, base, 'skills/next-federation/references/errors.md')
        )
      ).toBe(true)
    }
    const agents = readFileSync(join(dir, 'AGENTS.md'), 'utf8')
    expect(agents).toMatch(
      /^# Team rules\n\nUse pnpm\.\n\n<!-- next-federation:start -->/
    )
    expect(agents.match(/next-federation:start/g)).toHaveLength(1)
    const vscode = JSON.parse(
      readFileSync(join(dir, '.vscode/mcp.json'), 'utf8')
    )
    expect(Object.keys(vscode.servers)).toEqual(['other', 'next-federation'])
    expect(vscode.servers['next-federation'].args).toContain(
      `@next-federation/agents@${version}`
    )
    expect(
      JSON.parse(readFileSync(join(dir, '.mcp.json'), 'utf8')).mcpServers
    ).toHaveProperty('next-federation')
    expect(existsSync(join(dir, '.cursor/mcp.json'))).toBe(true)
  })

  test('never overwrites an MCP config it cannot parse', () => {
    write('.vscode/mcp.json', '{ // mine\n "servers": {} }\n')
    const out = execFileSync(
      'node',
      [CLI, 'init', '--dir', dir, '--skills', 'github'],
      {
        encoding: 'utf8',
      }
    )
    expect(out).toContain('skipped .vscode/mcp.json')
    expect(readFileSync(join(dir, '.vscode/mcp.json'), 'utf8')).toContain(
      '// mine'
    )
  })
})

type Reply = {
  result: {
    tools: Array<{ name: string }>
    content: Array<{ text: string }>
    isError?: boolean
  }
  error: { code: number }
}

describe('MCP server (CLI)', () => {
  function session(messages: object[]): Promise<Reply[]> {
    return new Promise((done, fail) => {
      const child = spawn('node', [CLI, 'mcp'])
      let out = ''
      child.stdout.on('data', (chunk) => (out += chunk))
      child.on('error', fail)
      child.on('close', () =>
        done(
          out
            .trim()
            .split('\n')
            .map((l) => JSON.parse(l) as Reply)
        )
      )
      child.stdin.end(
        `${messages.map((m) => JSON.stringify(m)).join('\n')}\nnot json\n`
      )
    })
  }

  test('initializes, lists tools, answers from the docs and inspects a signed descriptor', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ec', {
      namedCurve: 'P-256',
    })
    const base = 'https://nav.example.com/b/n1/'
    const file = await createDescriptorFile(
      {
        v: 1,
        name: 'navigation',
        buildId: 'n1',
        base,
        manifest: `${base}mf-manifest.json`,
        ssr: null,
        assets: {
          entry: `${base}remoteEntry.js`,
          exposes: { './Header': { css: [], js: [] } },
        },
      },
      {
        NF_COMPONENTS_SIGNING_KEY: JSON.stringify(
          privateKey.export({ format: 'jwk' })
        ),
      }
    )
    write('nf-components.json', JSON.stringify(file))
    const pub = publicKey.export({ format: 'jwk' })
    const replies = await session([
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18' },
      },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'nf_explain_error', arguments: { code: 'NF-043' } },
      },
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'nf_inspect_descriptor',
          arguments: {
            descriptor: join(dir, 'nf-components.json'),
            publicKeys: [pub],
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: {
          name: 'nf_read_doc',
          arguments: { path: '../../package.json' },
        },
      },
      { jsonrpc: '2.0', id: 6, method: 'nope' },
    ])
    expect(replies).toHaveLength(7) // the notification gets no reply
    expect(replies[0]!.result).toMatchObject({
      protocolVersion: '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: 'next-federation' },
    })
    expect(
      replies[1]!.result.tools.map((t: { name: string }) => t.name)
    ).toEqual([
      'nf_search_docs',
      'nf_read_doc',
      'nf_explain_error',
      'nf_doctor',
      'nf_inspect_descriptor',
      'nf_check_compat',
    ])
    expect(replies[2]!.result.content[0]!.text).toContain('# NF-043')
    expect(JSON.parse(replies[3]!.result.content[0]!.text)).toMatchObject({
      buildId: 'n1',
      signed: true,
      exposes: ['./Header'],
      signature: 'verified',
      problems: [],
    })
    expect(replies[4]!.result.isError).toBe(true)
    expect(replies[5]!.error.code).toBe(-32601)
    expect(replies[6]!.error.code).toBe(-32700)
  })
})
