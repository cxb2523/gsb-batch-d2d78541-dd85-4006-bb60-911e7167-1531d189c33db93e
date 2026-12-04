// Whether a host can use one expose of a remote component build: the checks
// the host runtime runs before any request, and nf-check-compat runs in CI.
import { NFError } from '@next-federation/sdk'
import { DEFAULT_REACT_RANGE, HOST_REACT_MODULES } from './components.ts'
import type {
  ComponentSharedModule,
  RemoteComponentDescriptor,
} from './components.ts'
import { satisfies } from './semver.ts'

/** The build facts the checks read; `remote` only names it in messages. */
export type CompatBuild = Pick<
  RemoteComponentDescriptor,
  'remote' | 'buildId' | 'shared' | 'assets'
>

/** Modules only a Next.js host provides (`@next-federation/next/components`). */
const NEXT_MODULES = new Set(['next/link', 'next/navigation', 'next/router'])

/** `16.5.0-canary.3` -> `16.5.0` (build metadata dropped too). */
const releaseOf = (version: string): string => version.replace(/[-+].*$/, '')

/**
 * The host version a range is checked against: a canary or prerelease Next
 * host (and the canary React an App Router host runs) counts by its release
 * numbers, everywhere (the descriptor check and hostSharesPlugin agree).
 */
export function comparedVersion(name: string, version: string): string {
  return NEXT_MODULES.has(name) || HOST_REACT_MODULES.includes(name)
    ? releaseOf(version)
    : version
}

function notProvidedHint(name: string): string {
  return NEXT_MODULES.has(name)
    ? 'next/link, next/navigation and next/router come only from a Next.js host that creates its remote components with @next-federation/next/components (App Router: next/link, next/navigation) or @next-federation/next/pages/components (Pages Router: next/link, next/router).'
    : 'Provide it with createRemoteComponent({ shared }), or let the remote bundle a copy (`fallback: true` in its `shared`).'
}

/**
 * The descriptor's shared modules, plus DEFAULT_REACT_RANGE for each React
 * module it does not list and the host registered: builds list React only
 * for another range, and every build made before remotes could declare one
 * was React 19-only.
 */
function sharedNeeds(
  d: CompatBuild,
  versions: Map<string, string>
): Array<[string, ComponentSharedModule]> {
  const needs = Object.entries(d.shared ?? {})
  for (const name of HOST_REACT_MODULES) {
    if (d.shared && Object.hasOwn(d.shared, name)) continue
    if (!versions.has(name)) continue
    needs.push([
      name,
      { requiredVersion: DEFAULT_REACT_RANGE, fallback: false },
    ])
  }
  return needs
}

/**
 * The build's signed asset list names every module it exposes: one it does
 * not list is refused before any request. A fact of the build, so it holds
 * until the host is given another build. Dev and older builds have no list.
 */
export function missingExpose(d: CompatBuild, expose: string): NFError | null {
  if (!d.assets || Object.hasOwn(d.assets.exposes, expose)) return null
  return new NFError(
    'NF-043',
    `${d.remote} (build ${d.buildId}) does not expose ${JSON.stringify(expose)}; it exposes ${
      Object.keys(d.assets.exposes)
        .map((k) => JSON.stringify(k))
        .join(', ') || 'nothing'
    }.`
  )
}

/**
 * Every shared module this expose needs that the host cannot satisfy: not
 * provided, or a version outside the remote's `requiredVersion`. A module
 * with `fallback` is never refused here: the build carries its own copy,
 * used unless the host's satisfies.
 */
export function unmetSharedModules(
  d: CompatBuild,
  expose: string,
  versions: Map<string, string>
): NFError[] {
  const unmet: NFError[] = []
  for (const [name, need] of sharedNeeds(d, versions)) {
    if (need.fallback) continue
    if (need.exposes && !need.exposes.includes(expose)) continue
    const version = versions.get(name)
    const who = `${d.remote}:${expose} (build ${d.buildId})`
    if (version === undefined) {
      unmet.push(
        new NFError(
          'NF-036',
          `${who} needs "${name}" from the host, which does not provide it. ${notProvidedHint(name)}`
        )
      )
    } else if (
      need.requiredVersion !== false &&
      !satisfies(comparedVersion(name, version), need.requiredVersion)
    ) {
      unmet.push(
        new NFError(
          'NF-036',
          `${who} needs "${name}" ${JSON.stringify(need.requiredVersion)}, but the host provides ${version}. Upgrade the host's copy, widen the remote's requiredVersion, or let the remote bundle a copy (\`fallback: true\`).`
        )
      )
    }
  }
  return unmet
}
