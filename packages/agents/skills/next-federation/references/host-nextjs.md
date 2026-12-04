# Next.js host

Docs: `guides/getting-started-app-router.mdx`, `guides/getting-started-pages-router.mdx`, `guides/remote-components/host-configuration.mdx`, `guides/remote-components/strict-descriptor.mdx`, `guides/remote-components/preload-and-events.mdx`.

## Setup every host needs

```ts
// next.config.ts
import { withNextFederation } from '@next-federation/next/config'
export default withNextFederation({})
```

Keep the federation in a file with no Next.js imports (`nf-types` loads it):

```ts
// lib/federation.config.ts
import { defineFederation } from '@next-federation/core'

export const federation = defineFederation({
  remotes: {
    shop: {
      origin: process.env.SHOP_ORIGIN!, // an origin, never a path
      components: {
        ssr: { publicKeys: [JSON.parse(process.env.SHOP_PUBLIC_KEY!)] },
        failClosed: true, // omit the remote instead of serving a stale or unsigned build
      },
    },
  },
  onEvent(event) {
    // Forward component:outcome to metrics: { remote, buildId, outcome, reason, code, ms }
  },
})
```

A missing origin must disable the remote, not point at a dev server.

## Islands

```ts
// lib/federation.ts (App Router)
import { createIslands } from '@next-federation/next/server'
import { federation } from './federation.config'
export const { RemoteIsland, preloadIsland, revalidateIsland } = createIslands(federation)
```

`<RemoteIsland remote="shop" island="ProductPanel" props={{ sku: 'A1' }} fallback={…} errorFallback={…} />`. Pages Router: `createPagesIslands` from `@next-federation/next/pages/server`. Props must be JSON.

## Remote components

Bind each expose in a `'use client'` module, from the entry for the router:

- App Router: `@next-federation/next/components`
- Pages Router: `@next-federation/next/pages/components`

```tsx
'use client'
import * as Ui from '@acme/ui'
import { createRemoteComponent } from '@next-federation/next/pages/components'

export const Header = createRemoteComponent({
  expose: './Header',
  shared: { '@acme/ui': { version: '2.1.0', module: Ui } }, // the installed version
  fallback: <HostHeader />,
  errorFallback: <HostHeader />,
})
```

Resolve the descriptor on the server and pass it unchanged:

- App Router: `getComponentDescriptor(federation, 'shop')` from `@next-federation/next/server`, in a Server Component.
- Pages Router: from `@next-federation/next/pages/server`, in `getServerSideProps` or `getStaticProps`.

Pages Router with a budget and fail closed:

```tsx
export const getServerSideProps: GetServerSideProps = async ({ res }) => {
  const result = await getComponentDescriptor(federation, 'shop', { strict: true })
  if (!result.ok) {
    res.setHeader('Cache-Control', 'no-store') // result.reason, result.code
    return { props: { header: null } }
  }
  const status = await Header.preload(result.descriptor, { timeoutMs: 500 })
  if (status.state !== 'ready') {
    res.setHeader('Cache-Control', 'no-store')
    return { props: { header: null } }
  }
  return { props: { header: result.descriptor } }
}
```

`timeoutMs` bounds only this caller; the shared load continues. `preload` with `timeoutMs` and a failed strict resolution emit `component:outcome`.

## Pages Router `_document` (required with remote components on React 19.2+)

```tsx
// pages/_document.tsx
import Document from 'next/document'
import type { DocumentContext } from 'next/document'
import { inlineSuspenseBoundaries } from '@next-federation/next/pages/server'

export default class MyDocument extends Document {
  static override async getInitialProps(ctx: DocumentContext) {
    const initial = await Document.getInitialProps(ctx)
    return { ...initial, html: inlineSuspenseBoundaries(initial.html) }
  }
}
```

Without it the build fails with `NF-044`, because React can send a server-rendered component hidden until JavaScript runs.

## Failure policy

| Setting | Effect |
| --- | --- |
| `components.failClosed: true` | Every plain `getComponentDescriptor` call fails closed: `null` on any failure, reason in `onEvent`. Keeps the route's caching (`components.revalidate`, or `dynamic: true` for no-store); a cached read can hide an outage, so use `dynamic: true` or `{ strict: true }` to fail closed on every request. |
| `{ strict: true }` per call | Typed `{ ok, reason, code }` result. `{ strict: false }` fails open for that call. |
| `failClosed: { reuseVerifiedSeconds: 30 }` | After a network or HTTP failure only, serve the last verified build for at most 60 s. |
| `components.ssr.refusalSeconds` | How long a refused build stays refused (default 300; `'build'` until another build). |
