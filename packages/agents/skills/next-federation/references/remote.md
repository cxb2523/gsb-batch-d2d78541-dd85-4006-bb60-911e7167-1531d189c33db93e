# Components remote

Docs: `guides/remote-components/vite-remote.mdx`, `guides/remote-components/rspack-remote.mdx`, `guides/remote-components/sharing-modules.mdx`, `guides/remote-components/reference.mdx`.

## Vite

```ts
// vite.config.ts — no @vitejs/plugin-react in the remote build (NF-002)
import { nextFederationComponents } from '@next-federation/vite'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [
    nextFederationComponents({
      name: 'navigation', // Module Federation container name
      base: 'https://nav-assets.example.com/', // the origin root; builds go under /b/<id>/
      exposes: { './Header': './src/Header.tsx' },
      shared: { '@acme/ui': { requiredVersion: '>=2.0.0 <3' } },
      react: '^18.3.0 || ^19.0.0', // only if React 18 hosts consume it
    }),
  ],
})
```

- `vite build` writes `dist/<buildId>/`. Serve with `nf-serve --dir dist`, or publish to a CDN.
- Sign every production build: set `NF_COMPONENTS_SIGNING_KEY` (a private EC P-256 JWK) in the build environment. An unsigned build renders in the browser only on hosts (`NF-028`, or `NF-042` for fail-closed hosts).
- Check a build: `nf-describe --dir dist/<buildId> --verify --public-key <public JWK>`.

## Rspack or webpack

Build with Module Federation 2.0, then describe the build: `nf-describe --dir dist/<buildId> --ssr-entry server/remoteEntry.js`. Set the React shares' `requiredVersion` for the range hosts may provide.

## Sharing

- React, `react-dom` and `next/*` always come from the host. Never list them in `shared`.
- A shared module is host-provided by default. `requiredVersion` must accept every host's installed version (`NF-036` otherwise).
- `fallback: true` bundles the remote's own copy for a library that tolerates two copies. Never for a context module or a store.
- A remote that accepts React 18 must avoid React 19-only APIs: `use`, `useActionState`, `useOptimistic`, `ref` as a prop, and `precedence` on `<link>` or `<style>`. Test on the lowest React and shared versions any host provides.
