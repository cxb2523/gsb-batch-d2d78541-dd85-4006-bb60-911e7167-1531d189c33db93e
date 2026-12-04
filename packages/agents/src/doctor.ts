import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, relative, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { installedVersion } from '@next-federation/server/node'
import { packageVersion } from './docs.ts'

export type Severity = 'error' | 'warn' | 'info'

export type Finding = {
  /** Stable id, for suppressing or tracking a finding. */
  id: string
  severity: Severity
  message: string
  /** How to fix it. */
  fix: string
  /** Project-relative file, when the finding is about one. */
  file?: string
}

const SOURCE = /\.(?:[cm]?[jt]sx?)$/
const SKIP = new Set(['node_modules', 'dist', 'out', 'build', 'coverage'])
const MAX_FILES = 20_000
const PRIVATE_JWK =
  /"kty"\s*:\s*"EC"[^}]*"d"\s*:\s*"|"d"\s*:\s*"[^"]+"[^}]*"kty"\s*:\s*"EC"/
const PUBLIC_ENV = /^(NEXT_PUBLIC_|VITE_|REACT_APP_)/

type Project = {
  dir: string
  deps: Record<string, string>
  sources: Array<{ file: string; text: string }>
}

function readProject(dir: string): Project {
  let deps: Record<string, string> = {}
  try {
    const manifest = JSON.parse(
      readFileSync(join(dir, 'package.json'), 'utf8')
    ) as {
      dependencies?: Record<string, string>
      devDependencies?: Record<string, string>
    }
    deps = { ...manifest.devDependencies, ...manifest.dependencies }
  } catch {
    // Not a package: every check that needs dependencies is skipped.
  }
  const sources: Project['sources'] = []
  const stack = [dir]
  while (stack.length > 0 && sources.length < MAX_FILES) {
    const current = stack.pop()!
    let names: string[]
    try {
      names = readdirSync(current)
    } catch {
      continue
    }
    for (const name of names) {
      if (name.startsWith('.') || SKIP.has(name)) continue
      const path = join(current, name)
      const stat = statSync(path, { throwIfNoEntry: false })
      if (!stat) continue
      if (stat.isDirectory()) stack.push(path)
      else if (SOURCE.test(name) && stat.size < 1_000_000) {
        sources.push({ file: rel(dir, path), text: readFileSync(path, 'utf8') })
      }
    }
  }
  return { dir, deps, sources }
}

const rel = (dir: string, path: string) =>
  relative(dir, path).split(sep).join('/')

function firstFile(dir: string, names: string[]): string | null {
  for (const name of names) if (existsSync(join(dir, name))) return name
  return null
}

/** `.env` files: name -> variables (values unquoted). */
function envFiles(
  dir: string
): Array<{ file: string; vars: Map<string, string> }> {
  let names: string[] = []
  try {
    names = readdirSync(dir).filter((n) => /^\.env(\..+)?$/.test(n))
  } catch {
    return []
  }
  return names.map((file) => {
    const vars = new Map<string, string>()
    for (const line of readFileSync(join(dir, file), 'utf8').split('\n')) {
      const m = /^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=\s*(.*)$/.exec(line)
      if (m) vars.set(m[1]!, m[2]!.replace(/^(['"])(.*)\1$/, '$2'))
    }
    return { file, vars }
  })
}

function trackedFiles(dir: string): string[] | null {
  try {
    return execFileSync('git', ['ls-files', '-z'], {
      cwd: dir,
      encoding: 'utf8',
    })
      .split('\0')
      .filter(Boolean)
  } catch {
    return null
  }
}

/**
 * Checks a project for next-federation mistakes that the library cannot catch
 * itself, or catches only at runtime. Reads files only; never runs project code
 * except the Pages Router `_document` check from the project's own
 * `@next-federation/next`.
 */
export async function runDoctor(
  dir: string = process.cwd()
): Promise<Finding[]> {
  const project = readProject(dir)
  const findings: Finding[] = []
  const add = (f: Finding) => findings.push(f)
  const nf = Object.keys(project.deps).filter((n) =>
    n.startsWith('@next-federation/')
  )
  const isNextHost = nf.includes('@next-federation/next')
  const isRemote = nf.includes('@next-federation/vite')
  const usesComponents = project.sources.some((s) =>
    /createRemoteComponent|nextFederationComponents|components\s*:\s*\{/.test(
      s.text
    )
  )

  // One release of every @next-federation package (they version together).
  const versions = new Map<string, string>()
  for (const name of nf) {
    const version = installedVersion(dir, name)
    if (version) versions.set(name, version)
  }
  const distinct = new Set(versions.values())
  if (distinct.size > 1) {
    add({
      id: 'versions-mismatch',
      severity: 'error',
      message: `@next-federation packages are on different versions: ${[...versions].map(([n, v]) => `${n}@${v}`).join(', ')}.`,
      fix: 'Install the same version of every @next-federation package; they are released together.',
    })
  }
  const library = [...distinct][0]
  let own: string | null = null
  try {
    own = packageVersion()
  } catch {
    // Run from a bundle without this package's manifest: nothing to compare.
  }
  if (library && own && !versions.has('@next-federation/agents')) {
    if (own !== library) {
      add({
        id: 'agents-version',
        severity: 'info',
        message: `These agent docs are for ${own}, but the project uses ${library}.`,
        fix: `Run npx -p @next-federation/agents@${library} nf-agents init, or add @next-federation/agents as a dev dependency.`,
      })
    }
  }

  if (isNextHost) {
    const config = firstFile(dir, [
      'next.config.ts',
      'next.config.mjs',
      'next.config.js',
      'next.config.cjs',
      'next.config.mts',
    ])
    const text = config ? readFileSync(join(dir, config), 'utf8') : ''
    if (!text.includes('withNextFederation')) {
      add({
        id: 'next-config-wrapper',
        severity: 'error',
        message: `${config ?? 'next.config'} does not wrap the config in withNextFederation (NF-017 at runtime).`,
        fix: "import { withNextFederation } from '@next-federation/next/config' and export default withNextFederation({ ... }).",
        ...(config ? { file: config } : {}),
      })
    }
    if (/pagesDocumentCheck\s*:\s*false/.test(text)) {
      add({
        id: 'pages-document-check-off',
        severity: 'warn',
        message:
          'The Pages Router _document check is turned off (pagesDocumentCheck: false).',
        fix: 'Keep it on unless no page server-renders a remote component; otherwise server-rendered components can be hidden until JavaScript runs.',
        ...(config ? { file: config } : {}),
      })
    } else {
      try {
        const load = createRequire(join(dir, 'package.json'))
        const entry = load.resolve('@next-federation/next/config')
        const mod = (await import(pathToFileURL(entry).href)) as {
          assertPagesDocumentInlines?: (dir: string) => void
        }
        mod.assertPagesDocumentInlines?.(dir)
      } catch (error) {
        const code = (error as { code?: unknown }).code
        if (code === 'NF-044') {
          add({
            id: 'pages-document',
            severity: 'error',
            message: (error as Error).message,
            fix: 'Return { ...initial, html: inlineSuspenseBoundaries(initial.html) } from getInitialProps in pages/_document.',
          })
        }
      }
    }
  }

  for (const { file, text } of project.sources) {
    if (/integrity\s*:\s*['"]unsafe-dev['"]/.test(text)) {
      add({
        id: 'unsafe-dev',
        severity: 'warn',
        file,
        message:
          "ssr.integrity: 'unsafe-dev' runs unverified remote code on the server.",
        fix: 'Use it only in a development config. In production, sign the remote and list its public key in ssr.publicKeys.',
      })
    }
    if (/allowInsecureHttp\s*:\s*true/.test(text)) {
      add({
        id: 'insecure-http',
        severity: 'warn',
        file,
        message: 'allowInsecureHttp: true accepts plain http remote origins.',
        fix: 'Serve remotes over https in production.',
      })
    }
    if (/\bfetchDescriptorInBrowser\s*\(/.test(text)) {
      add({
        id: 'unverified-spa-descriptor',
        severity: 'warn',
        file,
        message:
          'fetchDescriptorInBrowser does not check the descriptor signature.',
        fix: "Use fetchStrictComponentDescriptor(federation, remote) from '@next-federation/core/components', with the remote's public key in components.ssr.publicKeys.",
      })
    }
    if (
      /defineFederation\s*\(/.test(text) &&
      /components\s*:\s*\{/.test(text) &&
      !/publicKeys|pinned/.test(text) &&
      !/ssr\s*:\s*false/.test(text)
    ) {
      add({
        id: 'no-trust-policy',
        severity: 'warn',
        file,
        message:
          'A components remote has no ssr.publicKeys or ssr.pinned, so its builds render in the browser only and are never verified.',
        fix: "Add the remote's public JWK to components.ssr.publicKeys, or set ssr: false on purpose.",
      })
    }
  }
  const configs = project.sources.filter(
    (s) =>
      /defineFederation\s*\(/.test(s.text) && /components\s*:\s*\{/.test(s.text)
  )
  if (configs.length > 0 && !configs.some((s) => /failClosed/.test(s.text))) {
    add({
      id: 'failure-policy',
      severity: 'info',
      file: configs[0]!.file,
      message:
        'No components remote sets failClosed, so a failed descriptor fetch serves the last verified build, and unsigned builds render in the browser.',
      fix: 'Decide per remote: failClosed: true omits the remote instead (render a host fallback).',
    })
  }

  // Secrets.
  for (const { file, vars } of envFiles(dir)) {
    for (const [name, value] of vars) {
      if (PUBLIC_ENV.test(name) && PRIVATE_JWK.test(value)) {
        add({
          id: 'public-private-key',
          severity: 'error',
          file,
          message: `${name} holds a private key and is exposed to the browser.`,
          fix: 'Remove the "d" member: hosts need only the public key. Rotate the key, since it may have shipped.',
        })
      }
      if (name === 'NF_COMPONENTS_SIGNING_KEY' && !isRemote) {
        add({
          id: 'host-signing-key',
          severity: 'error',
          file,
          message:
            "A host project holds NF_COMPONENTS_SIGNING_KEY, the remote's private signing key.",
          fix: "Keep the private key in the remote's build environment only; give the host the public key.",
        })
      }
    }
  }
  const tracked = trackedFiles(dir)
  for (const file of tracked ?? []) {
    if (
      !/(^|\/)\.env(\..+)?$|\.(json|jwk|pem|txt|ya?ml|[cm]?[jt]sx?)$/.test(file)
    )
      continue
    if (/(^|\/)(node_modules|dist)\//.test(file)) continue
    let text: string
    try {
      if (statSync(join(dir, file)).size > 200_000) continue
      text = readFileSync(join(dir, file), 'utf8')
    } catch {
      continue
    }
    if (
      PRIVATE_JWK.test(text) ||
      (/(^|\/)\.env/.test(file) &&
        /^\s*NF_COMPONENTS_SIGNING_KEY\s*=/m.test(text))
    ) {
      add({
        id: 'committed-private-key',
        severity: 'error',
        file,
        message: 'A private signing key is committed to git.',
        fix: 'Remove it from the repository and its history, rotate the key, and keep the new one in your build secrets.',
      })
    }
  }

  if (usesComponents && (isNextHost || nf.includes('@next-federation/react'))) {
    const [major, minor] = process.versions.node.split('.').map(Number)
    if (isNextHost && (major! < 20 || (major === 20 && minor! < 16))) {
      add({
        id: 'node-version',
        severity: 'warn',
        message: `Node.js ${process.versions.node} cannot server-render remote components (needs 20.16 or newer).`,
        fix: 'Run the host on Node.js 20.16 or newer.',
      })
    }
  }

  // Skill copies left behind by an older nf-agents init.
  for (const base of ['.github/skills', '.claude/skills', '.agents/skills']) {
    const skill = join(dir, base, 'next-federation', 'SKILL.md')
    if (!existsSync(skill)) continue
    const version = /version:\s*['"]?([^'"\s]+)/.exec(
      readFileSync(skill, 'utf8')
    )?.[1]
    if (library && version && version !== library) {
      add({
        id: 'skill-outdated',
        severity: 'warn',
        file: rel(dir, skill),
        message: `The next-federation skill is for ${version}, but the project uses ${library}.`,
        fix: 'Run npx -p @next-federation/agents nf-agents init to update it.',
      })
    }
  }
  return findings
}

const ICON: Record<Severity, string> = { error: '✖', warn: '⚠', info: 'ℹ' }

/** Findings as text, errors first. */
export function formatFindings(findings: Finding[]): string {
  if (findings.length === 0) return '✔ nf-doctor: no problems found.\n'
  const order: Severity[] = ['error', 'warn', 'info']
  const sorted = [...findings].sort(
    (a, b) => order.indexOf(a.severity) - order.indexOf(b.severity)
  )
  const lines = sorted.map(
    (f) =>
      `${ICON[f.severity]} ${f.severity} [${f.id}]${f.file ? ` ${f.file}:` : ''} ${f.message}\n  fix: ${f.fix}`
  )
  const count = (s: Severity) => findings.filter((f) => f.severity === s).length
  lines.push(
    `nf-doctor: ${count('error')} error(s), ${count('warn')} warning(s), ${count('info')} note(s).`
  )
  return `${lines.join('\n')}\n`
}

/** nf-doctor [--dir <dir>] [--json]; returns the exit code (1 on any error). */
export async function runDoctorCli(argv: string[]): Promise<number> {
  const json = argv.includes('--json')
  const at = argv.indexOf('--dir')
  const dir = at !== -1 && argv[at + 1] ? argv[at + 1]! : process.cwd()
  const findings = await runDoctor(dir)
  process.stdout.write(
    json ? `${JSON.stringify(findings, null, 2)}\n` : formatFindings(findings)
  )
  return findings.some((f) => f.severity === 'error') ? 1 : 0
}
