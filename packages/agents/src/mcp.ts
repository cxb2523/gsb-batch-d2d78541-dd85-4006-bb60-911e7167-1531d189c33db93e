// A Model Context Protocol server over stdio (newline-delimited JSON-RPC 2.0):
// the next-federation docs of this release, nf-doctor and the build checks,
// as tools. No dependencies beyond next-federation's own packages.
import { readFile } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { parseComponentDescriptorFile } from '@next-federation/protocol'
import {
  checkComponentCompat,
  parseHostContract,
} from '@next-federation/server/node'
import type { HostContract } from '@next-federation/server/node'
import { explainError, packageVersion, readDoc, searchDocs } from './docs.ts'
import { runDoctor } from './doctor.ts'

const PROTOCOL_VERSIONS = [
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
]

type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
type Tool = {
  name: string
  description: string
  inputSchema: {
    type: 'object'
    properties: Record<string, object>
    required?: string[]
  }
  run(args: Record<string, unknown>): Promise<string>
}

/** A JSON document from an https or http URL (no cookies, no cache) or a file. */
async function readJsonSource(source: string): Promise<unknown> {
  if (/^https?:\/\//.test(source)) {
    const res = await fetch(source, { cache: 'no-store', credentials: 'omit' })
    if (!res.ok) throw new Error(`${source}: HTTP ${res.status}`)
    return res.json()
  }
  return JSON.parse(await readFile(source, 'utf8'))
}

const asKeys = async (value: unknown): Promise<object[]> => {
  const list = Array.isArray(value) ? value : value === undefined ? [] : [value]
  const keys: object[] = []
  for (const item of list) {
    const key = typeof item === 'string' ? await readJsonSource(item) : item
    const set = key as { keys?: unknown }
    if (Array.isArray(set?.keys)) keys.push(...(set.keys as object[]))
    else if (key && typeof key === 'object') keys.push(key)
  }
  for (const key of keys) {
    if ('d' in key)
      throw new Error(
        'A public key has "d": that is a private key. Pass the public JWK only.'
      )
  }
  return keys
}

async function descriptorFrom(source: unknown) {
  if (typeof source !== 'string')
    throw new Error('descriptor must be a URL or a file path.')
  const file = parseComponentDescriptorFile(await readJsonSource(source))
  if (!file) throw new Error(`${source} is not a v1 components descriptor.`)
  return file
}

export const TOOLS: Tool[] = [
  {
    name: 'nf_search_docs',
    description:
      'Search the next-federation docs for this release (guides, error pages, API reference). Returns page paths for nf_read_doc.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string' }, limit: { type: 'number' } },
      required: ['query'],
    },
    async run({ query, limit }) {
      const hits = searchDocs(
        String(query),
        typeof limit === 'number' ? limit : 5
      )
      if (hits.length === 0) return 'No matching page.'
      return hits
        .map((h) => `${h.path}: ${h.title}\n  ${h.snippet}`)
        .join('\n\n')
    },
  },
  {
    name: 'nf_read_doc',
    description:
      'Read one next-federation docs page by its path, for example "guides/remote-components/host-configuration.mdx" or "api/next.md".',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string' } },
      required: ['path'],
    },
    async run({ path }) {
      const text = readDoc(String(path))
      if (text === null)
        throw new Error(`No docs page at ${String(path)}. Use nf_search_docs.`)
      return text
    },
  },
  {
    name: 'nf_explain_error',
    description:
      'Explain a next-federation error code (NF-001 to NF-0xx): why it happens and how to fix it.',
    inputSchema: {
      type: 'object',
      properties: { code: { type: 'string' } },
      required: ['code'],
    },
    async run({ code }) {
      const found = explainError(String(code))
      if (!found) throw new Error(`Unknown code ${String(code)}.`)
      return found.text ?? `${found.code}: ${found.title} (${found.page})`
    },
  },
  {
    name: 'nf_doctor',
    description:
      'Check a project for next-federation mistakes: config wrapper, Pages Router _document, unverified descriptors, leaked private keys, version drift. Fix every error.',
    inputSchema: {
      type: 'object',
      properties: {
        dir: {
          type: 'string',
          description: "Project folder. Default: the server's working folder.",
        },
      },
    },
    async run({ dir }) {
      const findings = await runDoctor(
        typeof dir === 'string' ? dir : process.cwd()
      )
      return JSON.stringify(findings, null, 2)
    },
  },
  {
    name: 'nf_inspect_descriptor',
    description:
      'Read a components descriptor (URL or file): build, origin, server code, exposes, shared ranges and whether its digest and signature check out.',
    inputSchema: {
      type: 'object',
      properties: {
        descriptor: { type: 'string' },
        publicKeys: {
          type: 'array',
          description: 'Public JWKs, JWKS objects, or file paths to them.',
        },
      },
      required: ['descriptor'],
    },
    async run({ descriptor, publicKeys }) {
      const file = await descriptorFrom(descriptor)
      const keys = await asKeys(publicKeys)
      const { failures } = await checkComponentCompat(
        file,
        file.name,
        [],
        keys as never
      )
      return JSON.stringify(
        {
          name: file.name,
          buildId: file.buildId,
          base: file.base,
          builtAt: file.iat ? new Date(file.iat * 1000).toISOString() : null,
          serverCode: file.ssr !== null,
          signed: file.jws !== undefined,
          exposes: Object.keys(file.assets?.exposes ?? {}),
          shared: file.shared ?? {},
          problems:
            keys.length === 0
              ? failures.filter((f) => !/no --public-key/.test(f))
              : failures,
          signature:
            keys.length === 0
              ? 'not checked (pass publicKeys)'
              : failures.length === 0
                ? 'verified'
                : 'see problems',
        },
        null,
        2
      )
    },
  },
  {
    name: 'nf_check_compat',
    description:
      'Check a candidate remote build against host contracts (host-contract.json) before promotion: signature, exposes, shared ranges, server code.',
    inputSchema: {
      type: 'object',
      properties: {
        descriptor: { type: 'string' },
        remote: {
          type: 'string',
          description: "The remote's key in the hosts' config.",
        },
        contracts: {
          type: 'array',
          description: 'host-contract.json file paths or objects.',
        },
        publicKeys: {
          type: 'array',
          description: 'Public JWKs, JWKS objects, or file paths to them.',
        },
      },
      required: ['descriptor', 'remote', 'contracts', 'publicKeys'],
    },
    async run({ descriptor, remote, contracts, publicKeys }) {
      const file = await descriptorFrom(descriptor)
      const parsed: HostContract[] = []
      for (const item of Array.isArray(contracts) ? contracts : []) {
        const contract = parseHostContract(
          typeof item === 'string' ? await readJsonSource(item) : item
        )
        if (!contract)
          throw new Error(
            `Not a v1 host contract: ${typeof item === 'string' ? item : JSON.stringify(item)}`
          )
        parsed.push(contract)
      }
      const report = await checkComponentCompat(
        file,
        String(remote),
        parsed,
        (await asKeys(publicKeys)) as never
      )
      return JSON.stringify(
        { promote: report.failures.length === 0, ...report },
        null,
        2
      )
    },
  },
]

type Request = {
  jsonrpc: '2.0'
  id?: string | number | null
  method: string
  params?: Record<string, unknown>
}

/** The response to one JSON-RPC message, or null for a notification. */
export async function handleMessage(message: Request): Promise<Json | null> {
  const id = (message.id ?? null) as Json
  const reply = (result: Json) => ({ jsonrpc: '2.0', id, result })
  const fail = (code: number, text: string) => ({
    jsonrpc: '2.0',
    id,
    error: { code, message: text },
  })
  if (message.id === undefined) return null
  switch (message.method) {
    case 'initialize': {
      const asked = message.params?.protocolVersion
      return reply({
        protocolVersion:
          typeof asked === 'string' && PROTOCOL_VERSIONS.includes(asked)
            ? asked
            : PROTOCOL_VERSIONS[0]!,
        capabilities: { tools: {} },
        serverInfo: { name: 'next-federation', version: packageVersion() },
        instructions:
          'Docs and checks for the next-federation library, matching this release. Search with nf_search_docs before answering from memory, explain NF-xxx codes with nf_explain_error, and run nf_doctor after changing a project. Never fix an error by turning off descriptor verification.',
      })
    }
    case 'ping':
      return reply({})
    case 'tools/list':
      return reply({
        tools: TOOLS.map(({ name, description, inputSchema }) => ({
          name,
          description,
          inputSchema,
        })) as unknown as Json,
      })
    case 'tools/call': {
      const name = message.params?.name
      const tool = TOOLS.find((t) => t.name === name)
      if (!tool) return fail(-32602, `Unknown tool ${String(name)}.`)
      try {
        const text = await tool.run(
          (message.params?.arguments ?? {}) as Record<string, unknown>
        )
        return reply({ content: [{ type: 'text', text }] })
      } catch (error) {
        return reply({
          content: [
            {
              type: 'text',
              text: error instanceof Error ? error.message : String(error),
            },
          ],
          isError: true,
        })
      }
    }
    default:
      return fail(-32601, `Method not found: ${message.method}`)
  }
}

/** Serves MCP over stdin and stdout until stdin closes. */
export async function runMcpServer(
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout
): Promise<void> {
  const lines = createInterface({ input, crlfDelay: Infinity })
  for await (const line of lines) {
    if (line.trim() === '') continue
    let message: Request
    try {
      message = JSON.parse(line) as Request
    } catch {
      output.write(
        `${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })}\n`
      )
      continue
    }
    const response = await handleMessage(message)
    if (response !== null) output.write(`${JSON.stringify(response)}\n`)
  }
}
