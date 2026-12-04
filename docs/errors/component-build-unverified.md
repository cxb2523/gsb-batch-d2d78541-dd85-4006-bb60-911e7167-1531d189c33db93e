# NF-042: Remote component build refused: not verified

## Why This Error Occurred

The host resolved a descriptor with the strict policy (`{ strict: true }` or `fetchStrictComponentDescriptor`), and the build is not one it may render on the server. The result is `{ ok: false, reason: 'unsigned', code: 'NF-042' }`, with no descriptor at all. The message names the case:

- The descriptor is not signed or pinned for this host.
- The host has no `components.ssr` policy (`publicKeys` or `pinned`) for this remote.
- The build has no server code, or its manifest lists nested remotes.
- The host's Node.js is older than 20.16.

A bad signature is `NF-027`. A descriptor that could not be read is `NF-029`.

## Possible Ways to Fix It

- Sign the remote's builds with `NF_COMPONENTS_SIGNING_KEY`, and list the public key in the host:

  ```ts
  // federation.ts
  components: { ssr: { publicKeys: [/* the remote's public JWK */] } }
  ```

- Build the remote with server code, and expose nested components from their own remote.
- Run the host on Node.js 20.16 or newer.

## Useful Links

- [Remote components: integrity](../guides/remote-components/security.mdx#integrity-server-rendering)
- [Fail closed](../guides/remote-components/strict-descriptor.mdx)
