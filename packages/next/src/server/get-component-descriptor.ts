import type { Federation } from '@next-federation/core'
import {
  getDescriptorFile,
  skipStaticShellUntilReady,
} from '@next-federation/next/island-cache'
import {
  resolveByPolicy,
  resolveComponentDescriptor,
  resolveStrictComponentDescriptor,
} from './component-descriptor.ts'
import type {
  ComponentDescriptorOptions,
  RemoteComponentDescriptor,
  StrictComponentDescriptorResult,
} from './component-descriptor.ts'

/**
 * App Router: the build of a components remote this render uses, for the
 * `descriptor` prop of a component made with `createRemoteComponent`. Call it
 * in a Server Component. Cached per the host's caching model
 * (`next: { revalidate }`, or `'use cache'` + `cacheLife` with
 * cacheComponents); `dynamic: true` fetches per request (inside `<Suspense>`
 * with cacheComponents). Returns the last known build when the remote is down,
 * null when none was ever fetched. With cacheComponents, a render in a server
 * process that has not loaded the build yet is left out of the static shell
 * (`NF-039` is logged), so a static regeneration never keeps the components'
 * fallback as the page. With `{ strict: true }`: `{ ok: true, descriptor }`
 * for a build fetched now and verified for server rendering, else
 * `{ ok: false, reason, code }`. A remote with `components.failClosed`
 * resolves that way without the option, and returns null on failure.
 */
export function getComponentDescriptor(
  federation: Federation,
  remote: string,
  options: ComponentDescriptorOptions & { strict: true }
): Promise<StrictComponentDescriptorResult>
export function getComponentDescriptor(
  federation: Federation,
  remote: string,
  options?: ComponentDescriptorOptions & { strict?: false }
): Promise<RemoteComponentDescriptor | null>
export async function getComponentDescriptor(
  federation: Federation,
  remote: string,
  options: ComponentDescriptorOptions = {}
): Promise<RemoteComponentDescriptor | null | StrictComponentDescriptorResult> {
  if (options.strict) {
    // Fetched no-store, so the route renders per request (inside <Suspense>
    // with cacheComponents).
    const result = await resolveStrictComponentDescriptor(federation, remote)
    await skipStaticShellUntilReady(result.ok ? result.descriptor : null)
    return result
  }
  const closed = await resolveByPolicy(federation, remote, {
    ...options,
    get: getDescriptorFile,
  })
  const descriptor = closed
    ? closed.descriptor
    : await resolveComponentDescriptor(federation, remote, {
        ...options,
        get: getDescriptorFile,
      })
  // cacheComponents: a static regeneration before this process loaded the
  // build is kept out of the static shell instead of caching the fallback.
  await skipStaticShellUntilReady(descriptor)
  return descriptor
}
