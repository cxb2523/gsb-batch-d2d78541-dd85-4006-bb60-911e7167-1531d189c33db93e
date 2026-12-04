// Remote components descriptor API, shared by both routers: which build of a
// components remote this render uses. Resolved on the server (Server
// Component, getServerSideProps or getStaticProps) and passed as a prop to a
// component made with `createRemoteComponent`, so the browser loads the build
// the server rendered.
import type { ComponentTarget, Federation } from '@next-federation/core'
import {
  fetchStrictComponentDescriptor,
  fetchVerifiedComponentDescriptor,
  reportStrictFailure,
  settleStrictComponentDescriptor,
} from '@next-federation/core/components'
import type {
  StrictComponentDescriptorResult,
  StrictDescriptorReason,
  VerifiedDescriptorResult,
} from '@next-federation/core/components'
import { componentTrustRegistry, liveRefusal } from '@next-federation/protocol'
import type { RemoteComponentDescriptor } from '@next-federation/protocol'
import { canLoadServerCode } from '@next-federation/react/components/server-loader'
import { logger } from '@next-federation/sdk'
import { withEvents } from './component-events.ts'

export type {
  RemoteComponentDescriptor,
  StrictComponentDescriptorResult,
  StrictDescriptorReason,
}

export type ComponentDescriptorOptions = {
  /**
   * Fetch on every request (`cache: 'no-store'`). With `cacheComponents`,
   * render it inside `<Suspense>` (a dynamic hole); otherwise the descriptor
   * is cached for the remote's `components.revalidate` seconds.
   */
  dynamic?: boolean
  /**
   * Fail closed: return `{ ok: true, descriptor }` only for a build fetched
   * now (`no-store`), signed or pinned for this host, that the server can
   * render; otherwise `{ ok: false, reason, code }`, never a last known or
   * browser-only build. Emits a descriptor event either way. Without it,
   * the remote's `components.failClosed` decides: a fail-closed remote
   * resolves strictly and returns null on failure. `strict: false` fails
   * open for this call even then.
   */
  strict?: boolean
}

/**
 * The descriptor for a call without `strict: true`: fail closed (null on
 * any failure) when the remote's `components.failClosed` is set and the call
 * does not pass `strict: false`; otherwise null when it does not apply. It
 * reads the descriptor as a plain call does (`get`: the host's cache, or
 * `no-store` with `dynamic`), so a static or ISR route stays static.
 */
export async function resolveByPolicy(
  federation: Federation,
  remote: string,
  options: ComponentDescriptorOptions & {
    get: (target: ComponentTarget) => Promise<VerifiedDescriptorResult>
  }
): Promise<{ descriptor: RemoteComponentDescriptor | null } | null> {
  if (options.strict === false) return null
  if (federation.componentTarget(remote).failClosed === null) return null
  const result = await resolveStrictComponentDescriptor(
    federation,
    remote,
    options.dynamic ? undefined : options.get
  )
  return { descriptor: result.ok ? result.descriptor : null }
}

// The last descriptor each remote resolved: kept for when the remote is
// down (its build's assets are retained by nf-serve). Not a cache: every
// call fetches (through Next's caches), so Next always sees the fetch.
const lastKnown = new Map<string, RemoteComponentDescriptor>()

/**
 * The descriptor, marked `refused` when this server process refused the
 * build's code for a build fact (NF-027/NF-028, recorded by its remote
 * component runtimes; NF-036 is per expose, never recorded per build): the
 * browser then does not load it, from any boundary or navigation, until the
 * refusal expires (the remote's `ssr.refusalSeconds`, 5 minutes by default,
 * or never for `'build'`). Outside the signed
 * payload, so verification and pinning never see it.
 */
function withRefusal(
  descriptor: RemoteComponentDescriptor
): RemoteComponentDescriptor {
  // The runtimes record with performance.now (one clock per process).
  const code = liveRefusal(
    componentTrustRegistry().refusedBuilds,
    descriptor.remote,
    descriptor.base,
    performance.now()
  )
  return code ? { ...descriptor, refused: { code } } : descriptor
}

/** @internal Shared by the App Router and Pages Router entries. */
export async function resolveComponentDescriptor(
  federation: Federation,
  remote: string,
  options: ComponentDescriptorOptions & {
    get: (target: ComponentTarget) => Promise<VerifiedDescriptorResult>
  }
): Promise<RemoteComponentDescriptor | null> {
  const target = federation.componentTarget(remote)
  const key = `${remote} ${target.descriptorUrl}`
  const result = options.dynamic
    ? await fetchVerifiedComponentDescriptor(target, {
        init: { cache: 'no-store' },
      })
    : await options.get(target)
  if (!result.ok) {
    federation.emit({
      type: 'component:error',
      remote,
      code: result.code,
      ms: result.ms,
      ...(result.status === undefined ? {} : { status: result.status }),
    })
    const kept = lastKnown.get(key) ?? null
    logger.error(
      result.code,
      `${result.detail} ${kept ? `Rendering the last known build "${kept.buildId}".` : 'Rendering the fallback.'}`
    )
    return kept && withEvents(federation, withRefusal(kept))
  }
  const { verified } = result
  let { descriptor } = verified
  if (verified.code) {
    logger.warnOnce(
      verified.code,
      `${remote}@${descriptor.buildId}`,
      `${verified.detail} It renders in the browser only.`
    )
  }
  if (descriptor.ssr && !canLoadServerCode()) {
    logger.warnOnce(
      'NF-028',
      'node',
      'This Node.js has no process.getBuiltinModule (needs Node >= 20.16): remote components render in the browser only.'
    )
    descriptor = { ...descriptor, ssr: null }
  }
  lastKnown.set(key, descriptor)
  federation.emit({
    type: 'component:descriptor',
    remote,
    buildId: descriptor.buildId,
    ssr: descriptor.ssr !== null,
    ms: result.ms,
  })
  return withEvents(federation, withRefusal(descriptor))
}

/**
 * @internal Shared by the App Router and Pages Router entries: the strict
 * policy (`fetchStrictComponentDescriptor`), with the federation's events key
 * and this process's refusals on the descriptor it returns.
 */
export async function resolveStrictComponentDescriptor(
  federation: Federation,
  remote: string,
  get?: (target: ComponentTarget) => Promise<VerifiedDescriptorResult>
): Promise<StrictComponentDescriptorResult> {
  if (!canLoadServerCode()) {
    const detail =
      'This Node.js has no process.getBuiltinModule (needs Node >= 20.16), so it cannot render remote components on the server, and the strict policy refuses them.'
    const failure = {
      ok: false as const,
      reason: 'unsigned' as const,
      code: 'NF-042' as const,
      detail,
      ms: 0,
    }
    reportStrictFailure(federation, remote, failure)
    return failure
  }
  // `get`: the host's cached read (config-driven fail closed); otherwise
  // fetched now, no-store.
  const result = get
    ? settleStrictComponentDescriptor(
        federation,
        remote,
        await get(federation.componentTarget(remote))
      )
    : await fetchStrictComponentDescriptor(federation, remote)
  return result.ok
    ? {
        ...result,
        descriptor: withEvents(federation, withRefusal(result.descriptor)),
      }
    : result
}
