---
name: next-federation
description: Build, debug and release with the next-federation library (@next-federation/*). Use when a project adds a remote, renders remote components or islands in a Next.js (App Router or Pages Router) or React SPA host, builds a components remote with Vite or Rspack, signs or verifies descriptors, shares modules between a host and a remote, fixes an NF-xxx error, or promotes and rolls back a remote build.
metadata:
  version: '__VERSION__'
---

# next-federation

next-federation composes UI from separately deployed apps at runtime. A **host** (a Next.js app or a React SPA) renders UI from a **remote** in two ways:

- **Islands:** server-rendered React Server Component HTML fetched from an island remote.
- **Remote components:** client components loaded through Module Federation 2.0. A Next.js host server-renders them only for a build it verified (signed or pinned), and the browser hydrates them.

## First steps

1. Find out which side you are on. A host has `@next-federation/next` (Next.js) or `@next-federation/react` (SPA). A remote has `@next-federation/vite`, or uses `nf-describe` with Rspack or webpack.
2. Read the reference for that side before you change code:
   - [Next.js host](references/host-nextjs.md)
   - [SPA host](references/host-spa.md)
   - [Components remote](references/remote.md)
   - [Release a remote](references/release.md)
   - [Errors](references/errors.md): every `NF-xxx` code and its page
3. For anything else, search the docs for this exact version. Use the `next-federation` MCP tools (`nf_search_docs`, `nf_read_doc`, `nf_explain_error`) when they are available. Otherwise read `node_modules/@next-federation/agents/dist/docs/`, or https://next-federation-docs.vercel.app/llms.txt.
4. After every change, run `npx -p @next-federation/agents nf-doctor` (or the `nf_doctor` MCP tool), and fix every error it reports.

## Guardrails

These protect users from running unverified code and from shipping broken pages. Never trade one away to make an error go away. If a task seems to need it, stop and tell the user why.

1. **Never turn off verification to fix an error.** Do not add `ssr: { integrity: 'unsafe-dev' }` outside development, remove `publicKeys` or `pinned`, or render a build after a failed signature check. `NF-027` means the build failed verification; `NF-028` and `NF-042` mean it is not signed or pinned for this host. The fix is to sign the remote's build and give the host its public key.
2. **Private keys stay with the signer.** `NF_COMPONENTS_SIGNING_KEY` (a private JWK, with `"d"`) belongs only in the remote's build environment. A host gets only the public key. Never commit a private key, and never put one in a `NEXT_PUBLIC_`, `VITE_` or `REACT_APP_` variable.
3. **Keep `pages/_document` calling `inlineSuspenseBoundaries`** in a Pages Router host that server-renders remote components. Without it, React can send them hidden until JavaScript runs (`NF-044`). Use `withNextFederation(config, { pagesDocumentCheck: false })` only when no page server-renders a remote component.
4. **Every Next.js host wraps its config in `withNextFederation`** (`NF-017` otherwise). Never put `@next-federation/*` in `serverExternalPackages` (`NF-002`).
5. **Register shared modules before the first load,** with the version the host actually installs, from its `package.json`. Never copy the remote's version to make a range match (`NF-036`).
6. **React is always the host's.** Never list `react`, `react-dom` or `next` modules in a remote's `shared`. To accept React 18 hosts, set the Vite plugin's `react` option, and avoid React 19-only APIs in the remote.
7. **Choose a failure policy on purpose.** For a remote that must be verified, set `components.failClosed: true`, so a failed resolution omits the remote instead of serving a stale or unsigned build. Render a host-owned fallback rather than an unverified build.
8. **Release in order:** publish the immutable `/b/<id>/` files, run `nf-check-compat` against every host's contract, then move the signed `/_nf/components.json` pointer. Roll back by moving the pointer. Never delete the current or previous build.
9. **Do not use Next.js internals.** No `next/dist/**` imports and no `__NEXT_*` globals.

## Commands

| Command | What it does |
| --- | --- |
| `npx -p @next-federation/agents nf-doctor` | Checks this project for the mistakes above. `--json` for machine output. Exits 1 on an error. |
| `npx -p @next-federation/agents nf-agents init` | Installs or updates this skill, the `AGENTS.md` block and the MCP config. |
| `nf-describe --dir <build> --verify --public-key <jwk>` | Checks a described remote build and its signature. |
| `nf-host-contract` / `nf-check-compat` | Writes a host's contract; checks a candidate remote build against every host before promotion. |
