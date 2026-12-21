// The `github` tool set of a widget's agents (ctx.ai.agent and app.json `agents`), and the
// GitHub methods of ctx.connections: the whole REST/GraphQL API and GitHub's MCP tools.
//
// Nobody watches these run, so a change needs the connection's Access set to `auto` (the
// owner's own choice, in the connect form). Everything else is read-only twice over: REST
// goes through the GET-only proxy and MCP asks GitHub for its read-only mode.
//
// GitHub's MCP server has about a hundred tools. Offering each one would spend the agent's
// context on schemas it never uses, so it gets three: search the tools, call one, call the API.

import type { ToolDef, ToolResult } from '~/copilot/copilotAgentLoop'
import type { McpToolInfo } from '~/connections/contract'
import type { ProviderConnection } from '~/connections/providers/lib/types'
import { assertWriteAccess, connectionAccess } from '~/connections/credentials'
import { filterMcpTools } from '~/connections/providers/github'
import { githubMcpCall, githubMcpTools, githubSend } from '../github'
import { assertGraphqlRead, handleServiceRest } from '../serviceRest'

/** Changes one agent run may make. A run that reads hostile text (an issue, a README) can
 *  be talked into writing; this bounds what that costs. */
export const GITHUB_MAX_CHANGES_PER_RUN = 20
const RESULT_MAX_CHARS = 20_000
const TOOLS_PER_SEARCH = 15

type Params = Record<string, unknown>
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')
const obj = (v: unknown): Params | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Params) : undefined)

/** A GraphQL document that only reads may go through the read proxy. */
function isGraphqlRead(path: string, body: unknown): boolean {
  if (path !== '/graphql') return false
  try {
    assertGraphqlRead(obj(body) ?? {}, 'GitHub')
    return true
  } catch {
    return false
  }
}

/** One REST or GraphQL call. `write` tells whether it changed something. */
async function api(conn: ProviderConnection, input: Params, beforeWrite: () => void): Promise<{ result: unknown; write: boolean }> {
  const method = str(input.method).toUpperCase() || 'GET'
  const path = str(input.path)
  const params = obj(input.params) as Record<string, string | number> | undefined
  if (method === 'GET' || (method === 'POST' && isGraphqlRead(path, input.body))) {
    const body: Record<string, string> = path === '/graphql' ? { body: JSON.stringify(input.body ?? {}) } : {}
    return { result: await handleServiceRest('github', { apiKey: conn.apiKey, path, params: { ...params, ...body } }), write: false }
  }
  beforeWrite()
  return { result: await githubSend({ apiKey: conn.apiKey, write: true, method, path, params, body: input.body }), write: true }
}

/** ctx.connections.call('venueSend' | 'mcpTools' | 'mcpCall', id, params) from a backend. */
export async function callGithubConnection(conn: ProviderConnection, method: string, params: Params): Promise<unknown> {
  const write = connectionAccess(conn) === 'auto'
  if (method === 'mcpTools') return filterMcpTools(await githubMcpTools({ apiKey: conn.apiKey, write }), str(params.query))
  if (method === 'mcpCall') {
    try {
      return await githubMcpCall({ apiKey: conn.apiKey, write, tool: str(params.tool), args: obj(params.args) })
    } catch (err) {
      if (write) throw err
      // In read-only mode GitHub answers a tool that writes as if it did not exist.
      throw new Error(`${err instanceof Error ? err.message : String(err)} (only read-only tools work here: this connection's Access does not allow changes in the background)`, { cause: err })
    }
  }
  return (await api(conn, { ...params, method: str(params.method) || 'POST' }, () => assertWriteAccess('GitHub', conn, true))).result
}

const DEFS: ToolDef[] = [
  {
    name: 'github_tools',
    description: `Search GitHub's MCP tools. Returns up to ${TOOLS_PER_SEARCH} matches with their input schema, or every tool name when query is empty. Look a tool up before you call it with github_call.`,
    input_schema: { type: 'object', properties: { query: { type: 'string', description: 'Words the tool name or description must contain, e.g. "pull request review".' } } }
  },
  {
    name: 'github_call',
    description: 'Call one GitHub MCP tool by name, with arguments that follow its input schema (see github_tools).',
    input_schema: {
      type: 'object',
      properties: { tool: { type: 'string', description: 'Tool name, e.g. "list_issues".' }, args: { type: 'object', description: 'The tool arguments.' } },
      required: ['tool']
    }
  },
  {
    name: 'github_api',
    description: 'Call the GitHub REST API directly, or GraphQL with method POST and path "/graphql" (body { query, variables }). Use it for anything the MCP tools do not cover.',
    input_schema: {
      type: 'object',
      properties: {
        method: { type: 'string', enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], description: 'Default GET.' },
        path: { type: 'string', description: 'e.g. "/repos/octocat/hello-world/issues".' },
        params: { type: 'object', description: 'Query parameters.' },
        body: { type: 'object', description: 'JSON body.' }
      },
      required: ['path']
    }
  }
]

const READ_ONLY_NOTE = ' This connection is read-only here: calls that change data are refused, so report what you would have changed.'

/** The agent's three GitHub tools. `readOnly` (a consulted teammate) never writes, whatever
 *  the connection allows. `onChange` hears every change that went through. */
export function githubAgentTools(opts: {
  open: () => Promise<ProviderConnection>
  readOnly: boolean
  onChange: (action: string) => Promise<void>
}): { def: ToolDef; run: (input: Params) => Promise<ToolResult> }[] {
  let changes = 0
  let opened: Promise<{ conn: ProviderConnection; write: boolean }> | null = null
  const open = () => (opened ??= opts.open().then((conn) => ({ conn, write: !opts.readOnly && connectionAccess(conn) === 'auto' })))
  let listed: Promise<McpToolInfo[]> | null = null
  const tools = async (): Promise<McpToolInfo[]> => {
    const { conn, write } = await open()
    return (listed ??= githubMcpTools({ apiKey: conn.apiKey, write }))
  }
  const beforeWrite = (conn: ProviderConnection) => {
    if (opts.readOnly) throw new Error('A consulted agent only reads GitHub. Hand the change back to the agent that asked you.')
    assertWriteAccess('GitHub', conn, true)
    if (changes >= GITHUB_MAX_CHANGES_PER_RUN) throw new Error(`Change limit reached: one run may make at most ${GITHUB_MAX_CHANGES_PER_RUN} GitHub changes.`)
    changes++
  }
  const answer = (value: unknown): ToolResult => {
    const text = typeof value === 'string' ? value : JSON.stringify(value ?? null)
    return { content: text.length > RESULT_MAX_CHARS ? `${text.slice(0, RESULT_MAX_CHARS)}… (truncated)` : text }
  }

  const run: Record<string, (input: Params) => Promise<ToolResult>> = {
    async github_tools(input) {
      const { write } = await open()
      const query = str(input.query)
      const found = filterMcpTools(await tools(), query)
      const note = write ? '' : READ_ONLY_NOTE
      if (!query) return answer(`${found.map((t) => t.name).join(', ')}.${note}`)
      return answer(`${JSON.stringify(found.slice(0, TOOLS_PER_SEARCH))}${note}`)
    },
    async github_call(input) {
      const { conn } = await open()
      const name = str(input.tool)
      const tool = (await tools()).find((t) => t.name === name)
      if (!tool) throw new Error(`No GitHub tool "${name}" is available to you. Search with github_tools.${READ_ONLY_NOTE}`)
      if (!tool.readOnly) beforeWrite(conn)
      const res = await githubMcpCall({ apiKey: conn.apiKey, write: !tool.readOnly, tool: name, args: obj(input.args) })
      if (!tool.readOnly) await opts.onChange(name)
      return answer(res.resources.length ? { text: res.text, resources: res.resources } : res.data ?? res.text)
    },
    async github_api(input) {
      const { conn } = await open()
      const { result, write } = await api(conn, input, () => beforeWrite(conn))
      if (write) await opts.onChange(`${str(input.method).toUpperCase()} ${str(input.path)}`)
      return answer(result)
    }
  }
  return DEFS.map((def) => ({
    def,
    run: async (input) => {
      try {
        return await run[def.name]!(input)
      } catch (err) {
        return { content: `Error: ${err instanceof Error ? err.message : String(err)}`, isError: true }
      }
    }
  }))
}
