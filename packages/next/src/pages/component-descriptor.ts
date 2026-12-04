import type { Federation } from '@next-federation/core'
import { getDescriptorFile } from '../server/island-cache.legacy.ts'
import {
  resolveByPolicy,
  resolveComponentDescriptor,
  resolveStrictComponentDescriptor,
} from '../server/component-descriptor.ts'
import type {
  ComponentDescriptorOptions,
  RemoteComponentDescriptor,
  StrictComponentDescriptorResult,
} from '../server/component-descriptor.ts'

/**
 * Pages Router: the build of a components remote this render uses, for the
 * `descriptor` prop of a component made with `createRemoteComponent`. Call it
 * in `getServerSideProps` or `getStaticProps` and return it in `props`. Returns
 * the last known build when the remote is down, null when none was ever
 * fetched. With `{ strict: true }`: `{ ok: true, descriptor }` for a build
 * fetched now and verified for server rendering, else `{ ok: false, reason,
 * code }`. A remote with `components.failClosed` resolves that way without
 * the option, and returns null on failure.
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
  if (options.strict)
    return resolveStrictComponentDescriptor(federation, remote)
  const closed = await resolveByPolicy(federation, remote, {
    ...options,
    get: getDescriptorFile,
  })
  if (closed) return closed.descriptor
  return resolveComponentDescriptor(federation, remote, {
    ...options,
    get: getDescriptorFile,
  })
}
