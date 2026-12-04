// nf-check-compat: whether a candidate components build is safe to promote
// for every host that consumes it, before its pointer moves. nf-host-contract
// writes the host side of the check from a host build's installed packages.
import { readFile, writeFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import {
  comparedVersion,
  componentDescriptorDigest,
  isSemverVersion,
  missingExpose,
  parseComponentDescriptorFile,
  satisfies,
  unmetSharedModules,
} from '@next-federation/protocol'
import type { ComponentDescriptorFile } from '@next-federation/protocol'
import { logger } from '@next-federation/sdk'
import type { JWK } from 'jose'
import { jwsSignsPayload, signatureVerifies } from './describe.ts'
import { installedVersion } from './installed-version.ts'

/**
 * What one host build provides to remote components, published with that
 * build (`host-contract.json`): the exposes it renders per remote, the
 * shared module versions it registers, and whether it server-renders them.
 */
export type HostContract = {
  v: 1
  host: string
  /** The host renders these remotes on the server: their builds need server code. */
  ssr: boolean
  /** Per remote (the host's key): the exposes the host renders. */
  remotes: Record<string, { exposes: string[] }>
  /** Every shared module the host registers -> the version it registers. */
  shared: Record<string, string>
}

export type CompatReport = {
  /** Problems that block the promotion. */
  failures: string[]
  /** Worth a look, but not blocking (a remote that bundles its own copy). */
  warnings: string[]
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** A host contract, or null when `value` is not one. */
export function parseHostContract(value: unknown): HostContract | null {
  if (!isRecord(value) || value.v !== 1) return null
  const { host, ssr, remotes, shared } = value
  if (typeof host !== 'string' || host === '' || typeof ssr !== 'boolean') {
    return null
  }
  if (!isRecord(remotes) || !isRecord(shared)) return null
  const out: HostContract = { v: 1, host, ssr, remotes: {}, shared: {} }
  for (const [remote, entry] of Object.entries(remotes)) {
    if (!isRecord(entry) || !Array.isArray(entry.exposes)) return null
    if (
      !entry.exposes.every((e) => typeof e === 'string' && e.startsWith('./'))
    ) {
      return null
    }
    out.remotes[remote] = { exposes: [...(entry.exposes as string[])] }
  }
  for (const [name, version] of Object.entries(shared)) {
    if (typeof version !== 'string' || !isSemverVersion(version)) return null
    out.shared[name] = version
  }
  return out
}

/**
 * Checks a candidate build against each host's contract, as the host runtime
 * would before any request: its signature (one of `publicKeys`), each
 * expose a host renders, each shared module's range against the version
 * that host registers, and server code for a server-rendering host.
 */
export async function checkComponentCompat(
  file: ComponentDescriptorFile,
  remote: string,
  contracts: HostContract[],
  publicKeys: JWK[]
): Promise<CompatReport> {
  const failures: string[] = []
  const warnings: string[] = []
  const build = `${remote} build ${file.buildId}`
  if ((await componentDescriptorDigest(file)) !== file.digest) {
    failures.push(`${build}: the payload does not match its digest.`)
  }
  if (file.jws === undefined) {
    failures.push(`${build}: the descriptor is not signed.`)
  } else if (!jwsSignsPayload(file)) {
    failures.push(
      `${build}: the JWS signs another payload than the descriptor's.`
    )
  } else if (publicKeys.length === 0) {
    failures.push(
      `${build}: no --public-key given, so the signature is not checked.`
    )
  } else if (!(await signatureVerifies(file.jws, publicKeys))) {
    failures.push(
      `${build}: the signature does not verify with the given public key(s).`
    )
  }
  const target = { ...file, remote }
  for (const contract of contracts) {
    const host = `host ${contract.host}`
    const exposes = contract.remotes[remote]?.exposes
    if (!exposes) {
      failures.push(`${host}: its contract lists no remote "${remote}".`)
      continue
    }
    if (contract.ssr && file.ssr === null) {
      failures.push(
        `${host}: renders ${remote} on the server, but ${build} has no server code.`
      )
    }
    if (!file.assets) {
      failures.push(
        `${build}: the descriptor has no asset list, so its exposes cannot be checked.`
      )
    }
    const versions = new Map(Object.entries(contract.shared))
    for (const expose of exposes) {
      const missing = missingExpose(target, expose)
      if (missing) failures.push(`${host}: ${missing.message}`)
      for (const unmet of unmetSharedModules(target, expose, versions)) {
        failures.push(`${host}: ${unmet.message}`)
      }
    }
    for (const [name, need] of Object.entries(file.shared ?? {})) {
      if (!need.fallback || need.requiredVersion === false) continue
      if (need.exposes && !need.exposes.some((e) => exposes.includes(e)))
        continue
      const version = versions.get(name)
      if (version === undefined) {
        warnings.push(
          `${host}: does not provide "${name}"; ${build} uses its own copy.`
        )
      } else if (
        !satisfies(comparedVersion(name, version), need.requiredVersion)
      ) {
        warnings.push(
          `${host}: provides "${name}" ${version}, outside ${JSON.stringify(need.requiredVersion)}; ${build} uses its own copy.`
        )
      }
    }
  }
  return { failures: [...new Set(failures)], warnings }
}

/** A public EC P-256 JWK, or every key of a JWKS. */
function publicJwks(value: unknown, from: string): JWK[] {
  const keys =
    isRecord(value) && Array.isArray(value.keys) ? value.keys : [value]
  return keys.map((key) => {
    if (
      !isRecord(key) ||
      key.kty !== 'EC' ||
      key.crv !== 'P-256' ||
      'd' in key
    ) {
      throw new Error(
        `--public-key ${from}: not a public EC P-256 JWK or JWKS (JSON, without "d").`
      )
    }
    return key as JWK
  })
}

async function readJsonArg(value: string, flag: string): Promise<unknown> {
  let text = value
  if (/^https?:\/\//.test(value)) {
    const res = await fetch(value, { cache: 'no-store', credentials: 'omit' })
    if (!res.ok) throw new Error(`${flag} ${value}: HTTP ${res.status}.`)
    text = await res.text()
  } else if (!value.trim().startsWith('{')) {
    text = await readFile(value, 'utf8').catch(() => {
      throw new Error(`${flag} ${value}: not readable.`)
    })
  }
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new Error(`${flag} ${value}: not JSON.`)
  }
}

/** One output line: `warn` for what needs attention, `info` otherwise. */
export type CompatLog = (
  line: string,
  level?: 'info' | 'warn' | 'error'
) => void

const defaultLog: CompatLog = (line, level = 'info') => {
  if (level === 'info') logger.info(line)
  else process.stderr.write(`${line}\n`)
}

const CHECK_USAGE =
  'usage: nf-check-compat --descriptor <file | URL> --remote <host key> --contract <host-contract.json>... --public-key <JWK | JWKS | file>...'

/** nf-check-compat; returns the exit code (1 when a check fails). */
export async function runCheckCompatCli(
  argv: string[],
  log: CompatLog = defaultLog
): Promise<number> {
  try {
    const { values } = parseArgs({
      args: argv,
      options: {
        descriptor: { type: 'string' },
        remote: { type: 'string' },
        contract: { type: 'string', multiple: true },
        'public-key': { type: 'string', multiple: true },
      },
    })
    const contracts = values.contract ?? []
    if (!values.descriptor || !values.remote || contracts.length === 0) {
      throw new Error(CHECK_USAGE)
    }
    const file = parseComponentDescriptorFile(
      await readJsonArg(values.descriptor, '--descriptor')
    )
    if (!file)
      throw new Error(`--descriptor ${values.descriptor}: not a v1 descriptor.`)
    const keys = (
      await Promise.all(
        (values['public-key'] ?? []).map(async (k) =>
          publicJwks(await readJsonArg(k, '--public-key'), k)
        )
      )
    ).flat()
    const parsed = await Promise.all(
      contracts.map(async (c) => {
        const contract = parseHostContract(await readJsonArg(c, '--contract'))
        if (!contract)
          throw new Error(`--contract ${c}: not a v1 host contract.`)
        return contract
      })
    )
    const { failures, warnings } = await checkComponentCompat(
      file,
      values.remote,
      parsed,
      keys
    )
    for (const line of warnings) log(line, 'warn')
    for (const line of failures) log(line, 'error')
    if (failures.length > 0) {
      log(
        `${values.remote} build ${file.buildId}: ${failures.length} check(s) failed. Do not promote it.`,
        'error'
      )
      return 1
    }
    log(
      `${values.remote} build ${file.buildId}: compatible with ${parsed.map((c) => c.host).join(', ')}.`
    )
    return 0
  } catch (error) {
    log(error instanceof Error ? error.message : String(error), 'error')
    return 1
  }
}

/** `@scope/pkg/sub/path` -> `@scope/pkg`; `pkg/sub` -> `pkg`. */
function packageOf(specifier: string): string {
  const parts = specifier.split('/')
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]!
}

/**
 * The contract of the host at `root`: the installed version of each shared
 * module's package, or the version given as `name@version`. List the
 * modules the host registers.
 */
export function hostContract(options: {
  root: string
  host: string
  ssr: boolean
  exposes: Array<{ remote: string; expose: string }>
  shared: string[]
}): HostContract {
  const contract: HostContract = {
    v: 1,
    host: options.host,
    ssr: options.ssr,
    remotes: {},
    shared: {},
  }
  for (const { remote, expose } of options.exposes) {
    ;(contract.remotes[remote] ??= { exposes: [] }).exposes.push(expose)
  }
  for (const spec of options.shared) {
    // `name@version` for a module that is not an installed package.
    const at = spec.lastIndexOf('@')
    if (at > 0) {
      const version = spec.slice(at + 1)
      if (!isSemverVersion(version)) {
        throw new Error(`--shared ${spec}: ${version} is not a version.`)
      }
      contract.shared[spec.slice(0, at)] = version
      continue
    }
    const name = spec
    const version = installedVersion(options.root, packageOf(name))
    if (version === null) {
      throw new Error(
        `--shared ${name}: ${packageOf(name)} is not installed under ${options.root}.`
      )
    }
    contract.shared[name] = version
  }
  return contract
}

const CONTRACT_USAGE =
  'usage: nf-host-contract --host <name> --expose <remote>:<./Expose>... --shared <module | module@version>... [--ssr] [--root <dir>] [--out <file>]'

/** nf-host-contract; returns the exit code. */
export async function runHostContractCli(
  argv: string[],
  log: CompatLog = defaultLog
): Promise<number> {
  try {
    const { values } = parseArgs({
      args: argv,
      options: {
        host: { type: 'string' },
        expose: { type: 'string', multiple: true },
        shared: { type: 'string', multiple: true },
        ssr: { type: 'boolean' },
        root: { type: 'string' },
        out: { type: 'string' },
      },
    })
    if (!values.host || !values.expose?.length || !values.shared?.length) {
      throw new Error(CONTRACT_USAGE)
    }
    const exposes = values.expose.map((value) => {
      const at = value.indexOf(':')
      const expose = value.slice(at + 1)
      if (at <= 0 || !expose.startsWith('./')) {
        throw new Error(`--expose ${value}: expected <remote>:<./Expose>.`)
      }
      return { remote: value.slice(0, at), expose }
    })
    const contract = hostContract({
      root: values.root ?? process.cwd(),
      host: values.host,
      ssr: values.ssr === true,
      exposes,
      shared: values.shared,
    })
    const json = `${JSON.stringify(contract, null, 2)}\n`
    if (values.out) {
      await writeFile(values.out, json)
      log(`${values.host}: host contract written to ${values.out}.`)
    } else {
      process.stdout.write(json)
    }
    return 0
  } catch (error) {
    log(error instanceof Error ? error.message : String(error), 'error')
    return 1
  }
}
