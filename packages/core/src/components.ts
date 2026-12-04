// Remote components: fetch and verify a components remote's build descriptor.
// The host evaluates a remote's server code only for a build verified here;
// every other build renders in the browser only (secure by default).
import {
  COMPONENT_EVENT,
  COMPONENTS_JWS_TYPE,
  canonicalJson,
  componentDescriptorDigest,
  componentTrustRegistry,
  nowSeconds,
  parseComponentBuildDescriptor,
  trackComponentOutcome,
  verifiedKey,
  parseComponentDescriptorFile,
  sha384Integrity,
} from '@next-federation/protocol'
import type {
  ComponentBuildDescriptor,
  ComponentDescriptorFile,
  ComponentOutcomeEvent,
  ComponentTrustKind,
  RemoteComponentDescriptor,
} from '@next-federation/protocol'
import { DOCS_BASE, logger } from '@next-federation/sdk'
import type { NFErrorCode } from '@next-federation/sdk'
import { compactVerify, decodeProtectedHeader, importJWK } from 'jose'
import type {
  ComponentPublicKey,
  ComponentTarget,
  Federation,
} from './config.ts'
import type { StrictDescriptorReason } from './events.ts'
import { readBodyLimited } from './read-body.ts'

export type { RemoteComponentDescriptor, StrictDescriptorReason }
export { readBodyLimited }

export type ComponentDescriptorResult =
  | {
      ok: true
      file: ComponentDescriptorFile
      ms: number
      /**
       * When the remote served this response, in seconds since the epoch: its
       * `Date` header (never later than now). A host cache can hand back an
       * old response; this says how old.
       */
      fetchedAt?: number
    }
  | {
      ok: false
      code: 'NF-005' | 'NF-029'
      status?: number
      detail: string
      ms: number
      /** What failed: the request, its HTTP status, the body, or the build's origin. */
      reason?: 'network' | 'http' | 'parse' | 'origin'
    }

export type FetchComponentDescriptorOptions = {
  /** Injected; defaults to `globalThis.fetch`. */
  fetch?: typeof fetch
  /** Merged into the fetch call, e.g. `{ next: { revalidate } }` or `{ cache: 'no-store' }`. */
  init?: Record<string, unknown>
}

/** A descriptor body larger than this is refused (NF-029). */
export const MAX_DESCRIPTOR_BYTES: number = 1024 * 1024

/** An HTML page, or a 404: the origin is probably not a components remote. */
function notAComponentsRemote(response: Response): boolean {
  const type = response.headers.get('content-type') ?? ''
  return response.status === 404 || /^\s*text\/html\b/i.test(type)
}

const NOT_A_COMPONENTS_REMOTE = ` The origin answered HTML / 404: is it a components remote (does it serve /_nf/components.json)? A Next.js app can't be a remote (see ${DOCS_BASE.replace(/\/errors\/$/, '/guides/')}remote-components/sharing-from-a-next-app.mdx).`

function errorName(error: unknown): string {
  return typeof error === 'object' && error !== null
    ? String((error as { name?: unknown }).name)
    : ''
}

/**
 * Fetches a remote's current build descriptor. Never throws for remote
 * failures (NF-029: HTTP error, timeout, bad JSON or shape; NF-005: a build
 * served from an origin outside the remote's origins). No wall-clock reads:
 * timing uses `performance.now()`.
 */
export async function fetchComponentDescriptor(
  target: ComponentTarget,
  options: FetchComponentDescriptorOptions = {}
): Promise<ComponentDescriptorResult> {
  const doFetch = options.fetch ?? globalThis.fetch
  const started = performance.now()
  const ms = (): number => Math.round(performance.now() - started)
  const fail = (
    code: 'NF-005' | 'NF-029',
    reason: 'network' | 'http' | 'parse' | 'origin',
    detail: string,
    status?: number
  ): ComponentDescriptorResult => ({
    ok: false,
    code,
    reason,
    detail,
    ms: ms(),
    ...(status === undefined ? {} : { status }),
  })
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, target.timeoutMs)
  let text: string
  let hint = ''
  let fetchedAt = nowSeconds()
  try {
    const response = await doFetch(target.descriptorUrl, {
      ...options.init,
      credentials: 'omit',
      redirect: 'error',
      signal: controller.signal,
    })
    if (notAComponentsRemote(response)) hint = NOT_A_COMPONENTS_REMOTE
    const date = Date.parse(response.headers.get('date') ?? '')
    if (Number.isFinite(date)) {
      fetchedAt = Math.min(fetchedAt, Math.floor(date / 1000))
    }
    if (!response.ok) {
      return fail(
        'NF-029',
        'http',
        `${target.descriptorUrl} answered HTTP ${response.status}.${hint}`,
        response.status
      )
    }
    const bytes = await readBodyLimited(response, MAX_DESCRIPTOR_BYTES)
    if (!bytes) {
      return fail(
        'NF-029',
        'parse',
        `${target.descriptorUrl} is larger than ${MAX_DESCRIPTOR_BYTES} bytes.`
      )
    }
    text = new TextDecoder().decode(bytes)
  } catch (error) {
    if (
      timedOut ||
      errorName(error) === 'AbortError' ||
      errorName(error) === 'TimeoutError'
    ) {
      return fail(
        'NF-029',
        'network',
        `${target.descriptorUrl} timed out after ${target.timeoutMs} ms.`
      )
    }
    if (error instanceof TypeError) {
      return fail(
        'NF-029',
        'network',
        `${target.descriptorUrl} could not be fetched: ${error.message}`
      )
    }
    // Anything else (for example a framework control-flow error) propagates.
    throw error
  } finally {
    clearTimeout(timer)
  }
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    return fail(
      'NF-029',
      'parse',
      `${target.descriptorUrl} is not JSON.${hint}`
    )
  }
  const file = parseComponentDescriptorFile(json)
  if (!file) {
    return fail(
      'NF-029',
      'parse',
      `${target.descriptorUrl} is not a v1 components descriptor.`
    )
  }
  if (!target.allowedOrigins.includes(new URL(file.base).origin)) {
    return fail(
      'NF-005',
      'origin',
      `Build "${file.buildId}" is served from ${new URL(file.base).origin}, outside remote "${target.remote}"'s origins.`
    )
  }
  return { ok: true, file, ms: ms(), fetchedAt }
}

export type VerifiedComponentDescriptor = {
  descriptor: RemoteComponentDescriptor
  /** How the server code was trusted; null: browser-only. */
  trust: ComponentTrustKind | null
  /** Why SSR is off for this build (NF-027 integrity failure, NF-028 unverified). */
  code?: Extract<NFErrorCode, 'NF-027' | 'NF-028'>
  detail?: string
}

export { nowSeconds }

/** A build time further ahead than this is refused (clock skew allowance). */
const FUTURE_IAT_SECONDS = 60

function withinAge(iat: number | undefined, maxAgeSeconds: number): boolean {
  return iat !== undefined && nowSeconds() - iat <= maxAgeSeconds
}

const samePayload = (
  a: ComponentBuildDescriptor,
  b: ComponentBuildDescriptor
): boolean => canonicalJson(a) === canonicalJson(b)

async function verifySignature(
  jws: string,
  keys: ComponentPublicKey[]
): Promise<ComponentBuildDescriptor | null> {
  let kid: string | undefined
  try {
    const header = decodeProtectedHeader(jws)
    if (header.alg !== 'ES256' || header.typ !== COMPONENTS_JWS_TYPE) {
      return null
    }
    kid = header.kid
  } catch {
    return null
  }
  // Keys with the JWS kid first, then keys without a kid (rotation).
  const candidates = keys.filter(
    (k) => k.kid === undefined || kid === undefined || k.kid === kid
  )
  for (const key of candidates) {
    try {
      const { payload } = await compactVerify(
        jws,
        await importJWK({ ...key }, 'ES256'),
        { algorithms: ['ES256'] }
      )
      return parseComponentBuildDescriptor(
        JSON.parse(new TextDecoder().decode(payload)) as unknown
      )
    } catch {
      // Try the next key.
    }
  }
  return null
}

type TrustPolicy = NonNullable<ComponentTarget['ssr']>

/** How a descriptor was trusted, or why it was refused. */
export type DescriptorTrustResult =
  | { ok: true; trust: ComponentTrustKind }
  | { ok: false; code: 'NF-027' | 'NF-028'; detail: string }

/** The descriptor's payload fields (what is signed, pinned and digested). */
function payloadOf(file: ComponentDescriptorFile): ComponentBuildDescriptor {
  const { v, name, buildId, base, manifest, ssr, iat, assets, shared, types } =
    file
  return {
    v,
    name,
    buildId,
    base,
    manifest,
    ssr,
    ...(iat === undefined ? {} : { iat }),
    ...(assets === undefined ? {} : { assets }),
    ...(shared === undefined ? {} : { shared }),
    ...(types === undefined ? {} : { types }),
  }
}

/** The published digest must be the payload's, and the build time not ahead. */
function checkFile(
  target: ComponentTarget,
  file: ComponentDescriptorFile,
  digest: string
): Extract<DescriptorTrustResult, { ok: false }> | null {
  // A mismatch means the file was altered after the build (or hand-edited),
  // whatever else it carries.
  if (file.digest !== digest) {
    return {
      ok: false,
      code: 'NF-027',
      detail: `The descriptor of build "${file.buildId}" of remote "${target.remote}" carries a digest that is not its payload's.`,
    }
  }
  if (file.iat !== undefined && file.iat > nowSeconds() + FUTURE_IAT_SECONDS) {
    return {
      ok: false,
      code: 'NF-027',
      detail: `Build "${file.buildId}" of remote "${target.remote}" has a build time (iat) more than ${FUTURE_IAT_SECONDS} s in the future.`,
    }
  }
  return null
}

/** Signed by one of the policy's keys, pinned, or `unsafe-dev`; else refused. */
async function trustOf(
  target: ComponentTarget,
  policy: TrustPolicy,
  file: ComponentDescriptorFile,
  payload: ComponentBuildDescriptor,
  digest: string
): Promise<DescriptorTrustResult> {
  const { name, buildId, iat } = payload
  const refuse = (
    code: 'NF-027' | 'NF-028',
    detail: string
  ): DescriptorTrustResult => ({ ok: false, code, detail })
  if (target.name !== null && name !== target.name) {
    return refuse(
      'NF-027',
      `Build "${buildId}" names container "${name}", but remote "${target.remote}" expects "${target.name}".`
    )
  }
  if (file.jws !== undefined && policy.publicKeys.length > 0) {
    const signed = await verifySignature(file.jws, policy.publicKeys)
    if (!signed) {
      return refuse(
        'NF-027',
        `The descriptor of build "${buildId}" of remote "${target.remote}" is not signed by any configured public key.`
      )
    }
    if (!samePayload(signed, payload)) {
      return refuse(
        'NF-027',
        `The descriptor of build "${buildId}" of remote "${target.remote}" differs from its signed payload.`
      )
    }
    if (
      policy.maxAgeSeconds !== null &&
      !withinAge(iat, policy.maxAgeSeconds)
    ) {
      return refuse(
        'NF-027',
        `Build "${buildId}" of remote "${target.remote}" was signed ${iat === undefined ? 'without a build time' : 'too long ago'} (ssr.maxAge ${policy.maxAgeSeconds} s).`
      )
    }
    return { ok: true, trust: 'signature' }
  }
  const pin = policy.pinned[buildId]
  if (pin !== undefined) {
    if (digest !== pin) {
      return refuse(
        'NF-027',
        `Build "${buildId}" of remote "${target.remote}" does not match its pinned digest.`
      )
    }
    return { ok: true, trust: 'pinned' }
  }
  if (policy.unsafeDev) return { ok: true, trust: 'unsafe-dev' }
  return refuse(
    'NF-028',
    `Build "${buildId}" of remote "${target.remote}" is neither signed by a configured key nor pinned, so its server code is not evaluated.`
  )
}

/**
 * Decides whether the host may evaluate this build's server code. Returns the
 * descriptor a component made with `createRemoteComponent` takes, with `ssr`
 * kept only for a verified build: a JWS from one of `ssr.publicKeys` whose
 * payload equals the descriptor, a `pinned` digest equal to the payload's, or
 * `unsafe-dev`.
 */
export async function verifyComponentDescriptor(
  target: ComponentTarget,
  file: ComponentDescriptorFile
): Promise<VerifiedComponentDescriptor> {
  const payload = payloadOf(file)
  const { name, buildId, base, manifest, iat, assets, shared, types } = payload
  const { jws } = file
  // `shared` is kept even for a refused file: it names no URL, and the host
  // only uses it to refuse a load it could not satisfy (NF-036).
  const unstyled: RemoteComponentDescriptor = {
    remote: target.remote,
    name,
    buildId,
    base,
    manifest,
    ssr: null,
    maxBuilds: target.maxBuilds,
    ...(iat === undefined ? {} : { iat }),
    ...(shared === undefined ? {} : { shared }),
    // Carried so a server can re-verify the descriptor (the digest covers it).
    ...(types === undefined ? {} : { types }),
  }
  // The browser renders an unverified build too, with its stylesheets.
  const browserOnly: RemoteComponentDescriptor =
    assets === undefined ? unstyled : { ...unstyled, assets }
  const digest = await componentDescriptorDigest(payload)
  const refuse = (
    code: 'NF-027' | 'NF-028',
    detail: string
  ): VerifiedComponentDescriptor => ({
    // NF-027: the file is not what was built, so none of its URLs are used
    // (no stylesheet or modulepreload link from a URL the remote didn't sign).
    descriptor: code === 'NF-027' ? unstyled : browserOnly,
    trust: null,
    code,
    detail,
  })
  const bad = checkFile(target, file, digest)
  if (bad) return refuse(bad.code, bad.detail)
  const policy = target.ssr
  if (!policy || !payload.ssr) return { descriptor: browserOnly, trust: null }
  const outcome = await trustOf(target, policy, file, payload, digest)
  if (!outcome.ok) return refuse(outcome.code, outcome.detail)
  // The server loader evaluates only descriptors recorded here (or that it
  // re-verifies itself from `jws` / a pin): `ssr` in a prop is never enough.
  // The kind matters: `ssr.maxAge` bounds signed builds only.
  // Server only: a browser never loads server code.
  if (!(globalThis as { window?: unknown }).window) {
    componentTrustRegistry().verified.set(
      verifiedKey(target.remote, digest),
      outcome.trust
    )
  }
  return {
    descriptor: {
      ...browserOnly,
      ssr: payload.ssr,
      ...(jws === undefined ? {} : { jws }),
    },
    trust: outcome.trust,
  }
}

/**
 * Whether a descriptor is what the remote built, by the remote's `ssr` trust
 * policy (a signature from one of its keys, a pinned digest or
 * `unsafe-dev`), whether or not the build has server code. For tools that
 * trust the descriptor's other data (its type declarations); records nothing
 * in the process trust registry. A remote with `ssr: false` has no policy, so
 * nothing it serves verifies (NF-028).
 */
export async function verifyDescriptorTrust(
  target: ComponentTarget,
  file: ComponentDescriptorFile
): Promise<DescriptorTrustResult> {
  const payload = payloadOf(file)
  const digest = await componentDescriptorDigest(payload)
  const bad = checkFile(target, file, digest)
  if (bad) return bad
  if (!target.ssr) {
    return {
      ok: false,
      code: 'NF-028',
      detail: `Remote "${target.remote}" has \`ssr: false\`, so no trust policy (publicKeys or pinned) verifies its descriptor.`,
    }
  }
  return trustOf(target, target.ssr, file, payload, digest)
}

export type VerifiedDescriptorResult =
  | {
      ok: true
      verified: VerifiedComponentDescriptor
      ms: number
      /** When the remote served it (see `ComponentDescriptorResult`). */
      fetchedAt?: number
    }
  | Extract<ComponentDescriptorResult, { ok: false }>

/**
 * `fetchComponentDescriptor` then `verifyComponentDescriptor`, as one plain
 * result. Adapters cache this whole result: verification uses WebCrypto,
 * whose async work a cacheComponents prerender would otherwise see as
 * uncached I/O (and turn the component into a dynamic hole).
 */
export async function fetchVerifiedComponentDescriptor(
  target: ComponentTarget,
  options: FetchComponentDescriptorOptions = {}
): Promise<VerifiedDescriptorResult> {
  const result = await fetchComponentDescriptor(target, options)
  if (!result.ok) return result
  const verified = await verifyComponentDescriptor(target, result.file)
  return {
    ok: true,
    verified: await refuseUnloadableManifest(target, verified, options),
    ms: result.ms,
    ...(result.fetchedAt === undefined ? {} : { fetchedAt: result.fetchedAt }),
  }
}

/** Largest manifest the check reads (the server loader's own file limit). */
const MAX_MANIFEST_BYTES = 10 * 1024 * 1024

export type StrictComponentDescriptorResult =
  | {
      ok: true
      descriptor: RemoteComponentDescriptor
      ms: number
      /**
       * Set when this request failed in transport and the host serves the
       * build it last verified (`failClosed.reuseVerifiedSeconds`).
       */
      reused?: true
    }
  | {
      ok: false
      reason: StrictDescriptorReason
      code: NFErrorCode
      detail: string
      ms: number
      /** The HTTP status, for `reason: 'http'`. */
      status?: number
      /** The refused build, when its descriptor could be read. */
      buildId?: string
    }

/**
 * A remote's current build, only when this host can trust it: fetched with
 * `cache: 'no-store'`, signed or pinned for this host, and on a server with
 * server code the host may render (a browser accepts a browser-only build). Anything else is a failure with a `reason`: never a last
 * known build, an unsigned one or a browser-only one. Emits
 * `component:descriptor` (`outcome: 'ready'`), or on failure `component:error`
 * (`phase: 'descriptor'`, with `reason`) and `component:outcome` (`omit`).
 * Runs on a server and in a browser.
 */
export async function fetchStrictComponentDescriptor(
  federation: Federation,
  remote: string,
  options: Pick<FetchComponentDescriptorOptions, 'fetch'> = {}
): Promise<StrictComponentDescriptorResult> {
  const target = federation.componentTarget(remote)
  const fetchOptions: FetchComponentDescriptorOptions = {
    ...(options.fetch ? { fetch: options.fetch } : {}),
    init: { cache: 'no-store' },
  }
  if (!(globalThis as { window?: unknown }).window) {
    return settleStrictComponentDescriptor(
      federation,
      remote,
      await fetchVerifiedComponentDescriptor(target, fetchOptions)
    )
  }
  // A browser never runs server code: a build signed or pinned for this host
  // is enough, with or without server code.
  const fetched = await fetchComponentDescriptor(target, fetchOptions)
  if (!fetched.ok) {
    return settleStrictComponentDescriptor(federation, remote, fetched, false)
  }
  const verified = await verifyComponentDescriptor(target, fetched.file)
  const trust = await verifyDescriptorTrust(target, fetched.file)
  return settleStrictComponentDescriptor(
    federation,
    remote,
    {
      ok: true,
      ms: fetched.ms,
      ...(fetched.fetchedAt === undefined
        ? {}
        : { fetchedAt: fetched.fetchedAt }),
      verified: trust.ok
        ? { descriptor: verified.descriptor, trust: trust.trust }
        : {
            descriptor: verified.descriptor,
            trust: null,
            code: trust.code,
            detail: trust.detail,
          },
    },
    false
  )
}

/**
 * @internal Shared with `@next-federation/next`: the strict policy applied
 * to a resolved descriptor (fetched now, or read through the host's cache),
 * with its events, and the opt-in reuse after a transport failure.
 * `needsServerCode`: a server renders the build, so it must have verified
 * server code.
 */
export function settleStrictComponentDescriptor(
  federation: Federation,
  remote: string,
  fetched: VerifiedDescriptorResult,
  needsServerCode = true
): StrictComponentDescriptorResult {
  const target = federation.componentTarget(remote)
  const result = strictResult(remote, fetched, needsServerCode)
  let verified = lastVerified.get(federation)
  if (result.ok) {
    if (!verified) lastVerified.set(federation, (verified = new Map()))
    // When the remote last served it, not when a cache handed it back: the
    // reuse window counts from a real fetch.
    const at = (fetched.ok && fetched.fetchedAt) || nowSeconds()
    // An older response than the one recorded (a cache hit) changes nothing.
    const before = verified.get(remote)
    if (!before || at >= before.at) {
      verified.set(remote, { descriptor: result.descriptor, at })
    }
    federation.emit({
      type: 'component:descriptor',
      remote,
      buildId: result.descriptor.buildId,
      ssr: result.descriptor.ssr !== null,
      ms: result.ms,
      outcome: 'ready',
    })
    return result
  }
  // Opt-in: a transport failure does not prove the pointer moved, so serve
  // the build this process verified, for a bounded time. Never after a
  // parse or signature failure.
  const reuseFor = target.failClosed?.reuseVerifiedSeconds ?? 0
  const last = verified?.get(remote)
  if (
    reuseFor > 0 &&
    (result.reason === 'network' || result.reason === 'http') &&
    last &&
    nowSeconds() - last.at <= reuseFor
  ) {
    reportStrictFailure(federation, remote, result, { omitted: false })
    return {
      ok: true,
      descriptor: last.descriptor,
      ms: result.ms,
      reused: true,
    }
  }
  reportStrictFailure(federation, remote, result)
  return result
}

/** Per federation, per remote: the build the strict policy last verified, and when. */
const lastVerified = new WeakMap<
  Federation,
  Map<string, { descriptor: RemoteComponentDescriptor; at: number }>
>()

/**
 * Logs a strict failure and emits `component:error` (`phase: 'descriptor'`)
 * through `onEvent`, and `component:outcome` (`omit`): through `onEvent` on a
 * server, as the `nf:component` DOM event in a browser, like every other
 * component outcome there.
 * @internal Shared with `@next-federation/next`.
 */
export function reportStrictFailure(
  federation: Federation,
  remote: string,
  result: Extract<StrictComponentDescriptorResult, { ok: false }>,
  { omitted = true }: { omitted?: boolean } = {}
): void {
  if (!omitted) {
    logger.warn(
      result.code,
      `${result.detail} Serving the build verified last (failClosed.reuseVerifiedSeconds).`
    )
  } else {
    logger.error(result.code, result.detail)
  }
  federation.emit({
    type: 'component:error',
    remote,
    code: result.code,
    ms: result.ms,
    phase: 'descriptor',
    outcome:
      result.reason === 'unsigned' || result.reason === 'bad-signature'
        ? 'refused'
        : 'failed',
    reason: result.reason,
    ...(result.status === undefined ? {} : { status: result.status }),
    ...(result.buildId === undefined ? {} : { buildId: result.buildId }),
  })
  if (!omitted) return
  const outcome: ComponentOutcomeEvent = {
    type: 'component:outcome',
    remote,
    ...(result.buildId === undefined ? {} : { buildId: result.buildId }),
    env: typeof document === 'undefined' ? 'server' : 'client',
    outcome: trackComponentOutcome(remote, 'omit'),
    reason: result.reason,
    code: result.code,
    ms: result.ms,
  }
  if (typeof document === 'undefined') federation.emit(outcome)
  else
    document.dispatchEvent(
      new CustomEvent(COMPONENT_EVENT, { detail: outcome })
    )
}

function strictResult(
  remote: string,
  fetched: VerifiedDescriptorResult,
  needsServerCode: boolean
): StrictComponentDescriptorResult {
  if (!fetched.ok) {
    const reason =
      fetched.reason === 'origin'
        ? 'bad-signature'
        : (fetched.reason ??
          (fetched.status === undefined ? 'network' : 'http'))
    return {
      ok: false,
      reason,
      code: fetched.code,
      detail: fetched.detail,
      ms: fetched.ms,
      ...(fetched.status === undefined ? {} : { status: fetched.status }),
    }
  }
  const { verified, ms } = fetched
  const { descriptor } = verified
  if (
    verified.trust !== null &&
    !verified.code &&
    (descriptor.ssr || !needsServerCode)
  ) {
    return { ok: true, descriptor, ms }
  }
  if (verified.code === 'NF-027') {
    return {
      ok: false,
      reason: 'bad-signature',
      code: 'NF-027',
      detail:
        verified.detail ??
        `Build "${descriptor.buildId}" of remote "${remote}" failed verification.`,
      ms,
      buildId: descriptor.buildId,
    }
  }
  return {
    ok: false,
    reason: 'unsigned',
    code: 'NF-042',
    detail: needsServerCode
      ? `Build "${descriptor.buildId}" of remote "${remote}" is not verified for server rendering on this host, so the strict policy refuses it: ${verified.detail ?? 'the remote has no publicKeys or pinned builds here, or the build has no server code.'}`
      : `Build "${descriptor.buildId}" of remote "${remote}" is not signed or pinned for this host, so the strict policy refuses it: ${verified.detail ?? 'the remote has no publicKeys or pinned builds here.'}`,
    ms,
    buildId: descriptor.buildId,
  }
}

/**
 * A verified build the server loader would refuse anyway, decided from its
 * verified Module Federation manifest before any render: one that lists
 * remotes of its own (their code would load outside the loader), has no
 * remotes list, or whose manifest is not JSON. It comes back browser-only
 * (NF-028), so the host never defers a static page waiting for it nor asks
 * the loader to load it. A manifest that cannot be fetched or does not match
 * its sha384 decides nothing: the loader verifies every file again.
 */
async function refuseUnloadableManifest(
  target: ComponentTarget,
  verified: VerifiedComponentDescriptor,
  options: FetchComponentDescriptorOptions
): Promise<VerifiedComponentDescriptor> {
  const { descriptor } = verified
  if (verified.trust === null || !descriptor.ssr) return verified
  const { base, manifest } = descriptor
  const expected = manifest.startsWith(base)
    ? descriptor.ssr.integrity[manifest.slice(base.length)]
    : undefined
  if (expected === undefined) return verified
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), target.timeoutMs)
  let body: Uint8Array | null
  try {
    const response = await (options.fetch ?? globalThis.fetch)(manifest, {
      ...options.init,
      credentials: 'omit',
      redirect: 'error',
      signal: controller.signal,
    })
    if (!response.ok) return verified
    body = await readBodyLimited(response, MAX_MANIFEST_BYTES)
  } catch (error) {
    if (error instanceof TypeError || controller.signal.aborted) {
      return verified
    }
    // Anything else (for example a framework control-flow error) propagates.
    throw error
  } finally {
    clearTimeout(timer)
  }
  if (!body || (await sha384Integrity(body)) !== expected) return verified
  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder().decode(body))
  } catch {
    parsed = null
  }
  const remotes =
    typeof parsed === 'object' && parsed !== null
      ? (parsed as { remotes?: unknown }).remotes
      : null
  let detail: string | null = null
  if (parsed === null || typeof parsed !== 'object') {
    detail = `The build at ${base} has no Module Federation manifest the server loader could check (nested remotes, plugin version), so its server code is not evaluated.`
  } else if (!Array.isArray(remotes)) {
    detail = `The manifest of the build at ${base} has no remotes list, so nested remotes cannot be ruled out and its server code is not evaluated.`
  } else if (remotes.length > 0) {
    detail = `The build at ${base} lists remotes of its own: their code would load outside the server loader (unverified, on the real global), so its server code is not evaluated.`
  }
  if (detail === null) return verified
  const browserOnly = { ...descriptor }
  delete browserOnly.jws
  return {
    descriptor: { ...browserOnly, ssr: null },
    trust: null,
    code: 'NF-028',
    detail,
  }
}
