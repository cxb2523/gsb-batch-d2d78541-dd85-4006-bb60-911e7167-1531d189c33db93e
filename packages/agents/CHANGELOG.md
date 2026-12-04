# @next-federation/agents

## 0.5.0

### Minor Changes

- 16fc8d4: Add `@next-federation/agents`: one command, `npx -p @next-federation/agents nf-agents init`, sets up GitHub Copilot, Claude Code, Codex and Cursor for a next-federation project.
  
  - A `next-federation` skill in `.github/skills/`, `.claude/skills/` and `.agents/skills/`: the guardrails agents must keep (never turn off descriptor verification to fix an error, keep private keys out of hosts, keep the Pages Router `_document` helper, release in order), references for hosts, remotes and releases, and every `NF-xxx` code.
  - Docs bundled with each release, so agents read the docs for the installed version.
  - A dependency-free stdio MCP server (`nf-agents mcp`): search and read the docs, explain an `NF-xxx` code, run `nf-doctor`, inspect a descriptor and check a build against host contracts.
  - `nf-doctor`: checks a project for mistakes the library cannot catch at build time, such as a private key in a host or in git, packages on different versions, or an SPA fetch that skips the signature. It exits 1 on an error, for CI.
  - `@next-federation/next/config` exports `assertPagesDocumentInlines`, the `_document` check `nf-doctor` runs.

### Patch Changes

- Updated dependencies [acc7632]
- Updated dependencies [acc7632]
- Updated dependencies [5a49464]
- Updated dependencies [acc7632]
- Updated dependencies [acc7632]
- Updated dependencies [2e94700]
  - @next-federation/server@0.5.0
  - @next-federation/protocol@0.5.0
  - @next-federation/sdk@0.5.0
