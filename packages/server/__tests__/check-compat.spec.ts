import { generateKeyPairSync } from 'node:crypto'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ComponentBuildDescriptor } from '@next-federation/protocol'
import type { JWK } from 'jose'
import {
  checkComponentCompat,
  hostContract,
  parseHostContract,
  runCheckCompatCli,
} from '../src/node/check-compat.ts'
import type { HostContract } from '../src/node/check-compat.ts'
import { createDescriptorFile } from '../src/node/components-descriptor.ts'

function keyPair(kid: string): { priv: JWK; pub: JWK } {
  const { privateKey, publicKey } = generateKeyPairSync('ec', {
    namedCurve: 'P-256',
  })
  return {
    priv: { ...(privateKey.export({ format: 'jwk' }) as JWK), kid },
    pub: { ...(publicKey.export({ format: 'jwk' }) as JWK), kid },
  }
}

const base = 'https://nav.example.com/b/n1/'
const payload: ComponentBuildDescriptor = {
  v: 1,
  name: 'navigation',
  buildId: 'n1',
  base,
  manifest: `${base}mf-manifest.json`,
  ssr: { integrity: { 'mf-manifest.json': `sha384-${'A'.repeat(64)}` } },
  assets: {
    entry: `${base}remoteEntry.js`,
    exposes: { './Header': { css: [], js: [] } },
  },
  shared: {
    react: { requiredVersion: '^18.3.0 || ^19.0.0', fallback: false },
    'react-dom': { requiredVersion: '^18.3.0 || ^19.0.0', fallback: false },
    '@acme/ui': { requiredVersion: '>=16.1.2 <17', fallback: false },
  },
}

const contract = (
  host: string,
  react: string,
  coreUi: string,
  ssr = true
): HostContract => ({
  v: 1,
  host,
  ssr,
  remotes: { navigation: { exposes: ['./Header'] } },
  shared: { react, 'react-dom': react, '@acme/ui': coreUi },
})

const hosts = [
  contract('content', '19.3.1', '16.3.0'),
  contract('catalog', '19.3.1', '16.7.0'),
  contract('account', '18.3.1', '16.7.0', false),
  contract('checkout', '18.3.1', '16.7.0', false),
]

const { priv, pub } = keyPair('k1')
const signed = (p: ComponentBuildDescriptor = payload) =>
  createDescriptorFile(p, { NF_COMPONENTS_SIGNING_KEY: JSON.stringify(priv) })

test('a signed build whose ranges accept every host version passes', async () => {
  const report = await checkComponentCompat(
    await signed(),
    'navigation',
    hosts,
    [pub]
  )
  expect(report).toEqual({ failures: [], warnings: [] })
})

test('a React range that excludes React 18 hosts fails for those hosts only', async () => {
  const file = await signed({
    ...payload,
    shared: {
      ...payload.shared,
      react: { requiredVersion: '^19.0.0', fallback: false },
    },
  })
  const { failures } = await checkComponentCompat(file, 'navigation', hosts, [
    pub,
  ])
  expect(failures).toHaveLength(2)
  expect(failures[0]).toMatch(/^host account: .*"react" "\^19\.0\.0".*18\.3\.1/)
  expect(failures[1]).toMatch(/^host checkout: /)
})

test('a build that lists no React range is held to ^19.0.0, as the runtime does', async () => {
  const file = await signed({
    ...payload,
    shared: { '@acme/ui': payload.shared!['@acme/ui']! },
  })
  const { failures } = await checkComponentCompat(file, 'navigation', hosts, [
    pub,
  ])
  expect(failures.filter((f) => /host account/.test(f))).toHaveLength(2)
})

test('a missing expose, a UI library range miss and a missing share all fail', async () => {
  const file = await signed({
    ...payload,
    assets: {
      entry: `${base}remoteEntry.js`,
      exposes: { './NavigationHeader': { css: [], js: [] } },
    },
    shared: {
      ...payload.shared,
      '@acme/ui': { requiredVersion: '>=16.5.0 <17', fallback: false },
      superjson: { requiredVersion: '^2.0.0', fallback: false },
    },
  })
  const { failures } = await checkComponentCompat(
    file,
    'navigation',
    [hosts[0]!],
    [pub]
  )
  expect(failures.join('\n')).toMatch(/does not expose "\.\/Header"/)
  expect(failures.join('\n')).toMatch(
    /"@acme\/ui" ">=16\.5\.0 <17", but the host provides 16\.3\.0/
  )
  expect(failures.join('\n')).toMatch(
    /"superjson" from the host, which does not provide it/
  )
})

test('signature: unsigned, another key, or no key given each fail', async () => {
  const unsigned = await createDescriptorFile(payload, {})
  const other = keyPair('k2').pub
  expect(
    (await checkComponentCompat(unsigned, 'navigation', hosts, [pub])).failures
  ).toContain('navigation build n1: the descriptor is not signed.')
  expect(
    (await checkComponentCompat(await signed(), 'navigation', hosts, [other]))
      .failures[0]
  ).toMatch(/does not verify/)
  expect(
    (await checkComponentCompat(await signed(), 'navigation', hosts, []))
      .failures[0]
  ).toMatch(/no --public-key/)
})

test('a server-rendering host needs server code; a browser-only build passes the SPAs', async () => {
  const file = await signed({ ...payload, ssr: null })
  const { failures } = await checkComponentCompat(file, 'navigation', hosts, [
    pub,
  ])
  expect(failures).toEqual([
    'host content: renders navigation on the server, but navigation build n1 has no server code.',
    'host catalog: renders navigation on the server, but navigation build n1 has no server code.',
  ])
})

test('a fallback share outside a host range is a warning: the build uses its own copy', async () => {
  const file = await signed({
    ...payload,
    shared: {
      ...payload.shared,
      classnames: {
        requiredVersion: '^3.0.0',
        fallback: true,
        version: '3.0.0',
      },
    },
  })
  const withClassnames = {
    ...hosts[0]!,
    shared: { ...hosts[0]!.shared, classnames: '2.5.1' },
  }
  const report = await checkComponentCompat(
    file,
    'navigation',
    [withClassnames],
    [pub]
  )
  expect(report.failures).toEqual([])
  expect(report.warnings[0]).toMatch(
    /"classnames" 2\.5\.1, outside "\^3\.0\.0"/
  )
})

describe('files and the CLI', () => {
  let dir = ''
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'nf-compat-'))
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  test('nf-host-contract reads installed versions; nf-check-compat exits 0, then 1 for an incompatible build', async () => {
    for (const [name, version] of [
      ['react', '18.3.1'],
      ['react-dom', '18.3.1'],
      ['@acme/ui', '16.7.0'],
    ] as const) {
      await mkdir(join(dir, 'node_modules', name), { recursive: true })
      await writeFile(
        join(dir, 'node_modules', name, 'package.json'),
        JSON.stringify({ name, version })
      )
    }
    const generated = hostContract({
      root: dir,
      host: 'account',
      ssr: false,
      exposes: [{ remote: 'navigation', expose: './Header' }],
      shared: [
        'react',
        'react-dom',
        '@acme/ui',
        '@acme/ui/atoms/Button',
        '@acme/analytics@3.1.0',
      ],
    })
    expect(parseHostContract(JSON.parse(JSON.stringify(generated)))).toEqual(
      generated
    )
    expect(generated.shared['@acme/ui/atoms/Button']).toBe('16.7.0')
    expect(generated.shared['@acme/analytics']).toBe('3.1.0')
    await writeFile(join(dir, 'account.json'), JSON.stringify(generated))
    await writeFile(join(dir, 'key.json'), JSON.stringify({ keys: [pub] }))

    const lines: string[] = []
    const log = (line: string) => lines.push(line)
    const run = async (p: ComponentBuildDescriptor) => {
      await writeFile(
        join(dir, 'nf-components.json'),
        JSON.stringify(await signed(p))
      )
      return runCheckCompatCli(
        [
          '--descriptor',
          join(dir, 'nf-components.json'),
          '--remote',
          'navigation',
          '--contract',
          join(dir, 'account.json'),
          '--public-key',
          join(dir, 'key.json'),
        ],
        log
      )
    }
    expect(await run(payload)).toBe(0)
    expect(lines.pop()).toBe('navigation build n1: compatible with account.')
    const react19 = {
      ...payload,
      shared: {
        ...payload.shared,
        react: { requiredVersion: '^19.0.0', fallback: false },
      },
    }
    expect(await run(react19)).toBe(1)
    expect(lines.pop()).toMatch(/1 check\(s\) failed\. Do not promote it\./)
  })
})
