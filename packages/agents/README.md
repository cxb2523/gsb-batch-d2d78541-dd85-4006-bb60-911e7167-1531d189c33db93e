# @next-federation/agents

Set up AI coding agents (GitHub Copilot, Claude Code, Codex, Cursor) for a next-federation project with one command. They get a skill with the library's rules, docs that match the installed release, an MCP server and `nf-doctor`, a check that catches the mistakes the library can't catch itself.

## Install

```sh
npx -p @next-federation/agents nf-agents init
```

Or add it as a dev dependency, so its version follows the rest of `@next-federation/*`:

```sh
npm install -D @next-federation/agents
npx -p @next-federation/agents nf-agents init
```

## Usage

`nf-agents init` writes, in the current folder:

| File                                                                       | For                                               |
| -------------------------------------------------------------------------- | ------------------------------------------------- |
| `.github/skills/next-federation/`                                          | GitHub Copilot                                    |
| `.claude/skills/next-federation/`                                          | Claude Code                                       |
| `.agents/skills/next-federation/`                                          | Codex and other Agent Skills readers              |
| `AGENTS.md`                                                                | A short `next-federation` block; the rest is kept |
| `.vscode/mcp.json`, `.mcp.json`, `.cursor/mcp.json` (if `.cursor/` exists) | The `next-federation` MCP server                  |

Run it again after an upgrade. It replaces only what it wrote, and never overwrites an MCP config it can't parse (it says so instead). Codex reads MCP servers from `~/.codex/config.toml`: add `[mcp_servers.next-federation]` with the same command.

| Option                          | Description                                    |
| ------------------------------- | ---------------------------------------------- |
| `--dir <dir>`                   | The project folder. Default: the current one.  |
| `--skills github,claude,agents` | Which skill folders to write. Default: all.    |
| `--no-agents-md`, `--no-mcp`    | Skip the `AGENTS.md` block or the MCP configs. |

## The skill

`SKILL.md` lists the guardrails agents must keep: never turn off descriptor verification to fix an error, keep private signing keys out of hosts, keep the Pages Router `_document` helper, register shared modules before loading, choose a failure policy, and release in order. Its references cover Next.js hosts, SPA hosts, components remotes, releases and every `NF-xxx` code.

## nf-doctor

```sh
npx -p @next-federation/agents nf-doctor [--dir <dir>] [--json]
```

Checks a project and exits 1 on any error. It reads files only, except that it runs the Pages Router `_document` check from the project's own `@next-federation/next`.

| Id                          | Severity | Finds                                                                    |
| --------------------------- | -------- | ------------------------------------------------------------------------ |
| `versions-mismatch`         | error    | `@next-federation/*` packages on different versions                      |
| `next-config-wrapper`       | error    | A Next.js host without `withNextFederation` (`NF-017`)                   |
| `pages-document`            | error    | A Pages Router `_document` without `inlineSuspenseBoundaries` (`NF-044`) |
| `public-private-key`        | error    | A private JWK in a `NEXT_PUBLIC_`, `VITE_` or `REACT_APP_` variable      |
| `host-signing-key`          | error    | `NF_COMPONENTS_SIGNING_KEY` in a host project                            |
| `committed-private-key`     | error    | A private JWK, or a `.env` with the signing key, tracked by git          |
| `unsafe-dev`                | warn     | `ssr.integrity: 'unsafe-dev'` in source                                  |
| `insecure-http`             | warn     | `allowInsecureHttp: true`                                                |
| `unverified-spa-descriptor` | warn     | `fetchDescriptorInBrowser`, which does not check signatures              |
| `no-trust-policy`           | warn     | A components remote with no `ssr.publicKeys` or `ssr.pinned`             |
| `pages-document-check-off`  | warn     | `pagesDocumentCheck: false`                                              |
| `node-version`              | warn     | Node.js older than 20.16 on a host that server-renders remote components |
| `skill-outdated`            | warn     | A skill copy for another release                                         |
| `failure-policy`            | info     | No components remote sets `failClosed`                                   |
| `agents-version`            | info     | These docs are for another release than the project's                    |

## MCP server

```sh
nf-agents mcp
```

A stdio MCP server, with no dependencies beyond `@next-federation/*`. Every tool reads the docs bundled with this release.

| Tool                    | Does                                                                             |
| ----------------------- | -------------------------------------------------------------------------------- |
| `nf_search_docs`        | Searches the guides, error pages and API reference                               |
| `nf_read_doc`           | Reads one page by path                                                           |
| `nf_explain_error`      | The page for an `NF-xxx` code                                                    |
| `nf_doctor`             | Runs `nf-doctor` on a folder, as JSON                                            |
| `nf_inspect_descriptor` | A descriptor's build, exposes, shared ranges, digest and signature (URL or file) |
| `nf_check_compat`       | A candidate build against host contracts, as `nf-check-compat` does              |

## API

Exported from `@next-federation/agents`: `initAgents(options)`, `runDoctor(dir)`, `formatFindings(findings)`, `searchDocs(query, limit?)`, `readDoc(path)`, `explainError(code)`, `listDocs()`, `handleMessage(message)` and `runMcpServer(input?, output?)`. The skill is at `SKILL_DIR` and the docs at `DOCS_DIR`.

## Learn more

- [Use next-federation with AI agents](https://github.com/tariqule/next-federation/blob/main/docs/guides/ai-agents.mdx)
- [Release a remote](https://github.com/tariqule/next-federation/blob/main/docs/guides/remote-components/releasing.mdx)
