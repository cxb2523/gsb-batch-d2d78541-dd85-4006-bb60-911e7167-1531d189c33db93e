import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { SKILL_DIR, packageVersion } from './docs.ts'

/** Where each agent reads project skills. */
export const SKILL_TARGETS = {
  github: '.github/skills', // GitHub Copilot
  claude: '.claude/skills', // Claude Code
  agents: '.agents/skills', // OpenAI Codex and other Agent Skills readers
} as const

export type SkillTarget = keyof typeof SKILL_TARGETS

export type InitOptions = {
  dir?: string
  /** Skill folders to write. Default: all. */
  skills?: SkillTarget[]
  /** Write the AGENTS.md block. Default true. */
  agentsMd?: boolean
  /** Write MCP server configs (.vscode/mcp.json, .mcp.json, .cursor/mcp.json if .cursor exists). Default true. */
  mcp?: boolean
}

export type InitResult = {
  written: string[]
  /** Files left alone because they could not be merged safely, with why. */
  skipped: Array<{ file: string; reason: string }>
}

const START = '<!-- next-federation:start -->'
const END = '<!-- next-federation:end -->'

function agentsBlock(version: string): string {
  return `${START}
## next-federation (${version})

This project uses next-federation. Before changing anything that touches a remote, an island, a remote component, a descriptor or an \`NF-xxx\` error:

- Use the \`next-federation\` skill, and the \`next-federation\` MCP tools (\`nf_search_docs\`, \`nf_explain_error\`, \`nf_doctor\`) for docs that match this version.
- Never turn off verification to fix an error: no \`ssr.integrity: 'unsafe-dev'\` outside development, no removed \`publicKeys\`, no rendering after a failed signature check.
- Never put a private signing key in a host, a public env variable or git.
- Run \`npx -p @next-federation/agents nf-doctor\` after each change and fix every error it reports.
${END}`
}

function writeAgentsMd(dir: string, version: string): string {
  const file = join(dir, 'AGENTS.md')
  const block = agentsBlock(version)
  const before = existsSync(file) ? readFileSync(file, 'utf8') : ''
  const start = before.indexOf(START)
  const end = before.indexOf(END)
  const next =
    start !== -1 && end > start
      ? `${before.slice(0, start)}${block}${before.slice(end + END.length)}`
      : before === ''
        ? `# AGENTS.md\n\n${block}\n`
        : `${before.replace(/\n*$/, '\n\n')}${block}\n`
  writeFileSync(file, next)
  return 'AGENTS.md'
}

/**
 * The command an MCP client runs: the project's install, or this exact
 * version. Always names the package, so npx never runs another package that
 * happens to be called nf-agents.
 */
function mcpCommand(
  dir: string,
  version: string
): { command: string; args: string[] } {
  const local = existsSync(
    join(dir, 'node_modules', '@next-federation', 'agents', 'package.json')
  )
  const spec = local
    ? '@next-federation/agents'
    : `@next-federation/agents@${version}`
  return { command: 'npx', args: ['-y', '-p', spec, 'nf-agents', 'mcp'] }
}

/** Merges the server into a JSON config under `key`; null when the file is not plain JSON. */
function mergeMcp(
  file: string,
  key: 'servers' | 'mcpServers',
  server: object
): boolean {
  let config: Record<string, unknown> = {}
  if (existsSync(file)) {
    try {
      config = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
    } catch {
      return false // JSON with comments or invalid: never overwrite a user's file
    }
  }
  const servers = (config[key] ?? {}) as Record<string, unknown>
  config[key] = { ...servers, 'next-federation': server }
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`)
  return true
}

/**
 * Installs the next-federation skill, the AGENTS.md block and the MCP server
 * config into a project. Safe to run again: it replaces only what it wrote.
 */
export function initAgents(options: InitOptions = {}): InitResult {
  const dir = options.dir ?? process.cwd()
  const version = packageVersion()
  const result: InitResult = { written: [], skipped: [] }
  for (const target of options.skills ??
    (Object.keys(SKILL_TARGETS) as SkillTarget[])) {
    const dest = join(dir, SKILL_TARGETS[target], 'next-federation')
    rmSync(dest, { recursive: true, force: true })
    mkdirSync(dirname(dest), { recursive: true })
    cpSync(SKILL_DIR, dest, { recursive: true })
    result.written.push(`${SKILL_TARGETS[target]}/next-federation/`)
  }
  if (options.agentsMd !== false)
    result.written.push(writeAgentsMd(dir, version))
  if (options.mcp !== false) {
    const { command, args } = mcpCommand(dir, version)
    const configs: Array<[string, 'servers' | 'mcpServers', object]> = [
      ['.vscode/mcp.json', 'servers', { type: 'stdio', command, args }],
      ['.mcp.json', 'mcpServers', { command, args }],
    ]
    if (existsSync(join(dir, '.cursor'))) {
      configs.push(['.cursor/mcp.json', 'mcpServers', { command, args }])
    }
    for (const [file, key, server] of configs) {
      if (mergeMcp(join(dir, file), key, server)) result.written.push(file)
      else
        result.skipped.push({
          file,
          reason: 'not plain JSON; add the next-federation server by hand',
        })
    }
  }
  return result
}

const USAGE = `usage: nf-agents init [--dir <dir>] [--skills github,claude,agents] [--no-agents-md] [--no-mcp]
       nf-agents doctor [--dir <dir>] [--json]
       nf-agents mcp`

/** nf-agents init; returns the exit code. */
export function runInitCli(argv: string[]): number {
  const value = (flag: string) => {
    const at = argv.indexOf(flag)
    return at !== -1 ? argv[at + 1] : undefined
  }
  const skillsArg = value('--skills')
  const skills = skillsArg?.split(',').map((s) => s.trim()) as
    | SkillTarget[]
    | undefined
  if (skills?.some((s) => !(s in SKILL_TARGETS))) {
    process.stderr.write(
      `--skills takes ${Object.keys(SKILL_TARGETS).join(', ')}.\n${USAGE}\n`
    )
    return 1
  }
  const dir = value('--dir')
  const { written, skipped } = initAgents({
    ...(dir ? { dir } : {}),
    ...(skills ? { skills } : {}),
    agentsMd: !argv.includes('--no-agents-md'),
    mcp: !argv.includes('--no-mcp'),
  })
  const lines = [
    `next-federation agent setup (${packageVersion()}):`,
    ...written.map((f) => `  wrote ${f}`),
    ...skipped.map((s) => `  skipped ${s.file}: ${s.reason}`),
    'Codex reads MCP servers from ~/.codex/config.toml: add [mcp_servers.next-federation] with the same command.',
    'Next: run npx -p @next-federation/agents nf-doctor.',
  ]
  process.stdout.write(`${lines.join('\n')}\n`)
  return 0
}

export { USAGE }
