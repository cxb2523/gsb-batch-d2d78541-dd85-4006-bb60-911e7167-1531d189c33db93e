# SPA host

Docs: `guides/getting-started-spa.mdx`, `guides/remote-components/host-configuration.mdx#render-in-an-spa`, `guides/remote-components/strict-descriptor.mdx#in-an-spa`.

An SPA never runs remote server code. Verify the descriptor before anything loads:

```ts
import { defineFederation } from '@next-federation/core'
import { fetchStrictComponentDescriptor } from '@next-federation/core/components'
import { createRemoteComponent, registerSharedModules } from '@next-federation/react/components'

const federation = defineFederation({
  remotes: {
    navigation: {
      origin: import.meta.env.VITE_NAVIGATION_ORIGIN,
      components: { ssr: { publicKeys: [JSON.parse(import.meta.env.VITE_NAVIGATION_PUBLIC_KEY)] } },
    },
  },
})

registerSharedModules({ '@acme/ui': { version: '2.1.0', module: Ui } }) // before the first load

const result = await fetchStrictComponentDescriptor(federation, 'navigation')
root.render(result.ok ? <Navigation descriptor={result.descriptor} /> : <HostHeader />)
```

- The public key is built in. The private key never reaches the SPA.
- A bad or missing signature, or an unreachable descriptor, is `{ ok: false }`. Never fall back to `fetchDescriptorInBrowser`, which does not check signatures.
- Browser events arrive as the `nf:component` DOM event on `document`. To record `component:outcome`, await `Navigation.preload(result.descriptor, { timeoutMs })` before mounting.
- Do not send the host's cookies to the remote origin.
