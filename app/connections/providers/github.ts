// GitHub: the whole REST and GraphQL API, plus every tool of GitHub's own MCP server,
// with the user's token. All of it goes through POST /api/connections/services
// (server/utils/serviceRest.ts for reads, server/utils/github.ts for changes and MCP).
//
// Reads work on any connection. A change needs the connection's Access setting to allow
// it (assertWriteAccess), and the caller to have asked the user first: the widget bridge
// shows the confirmation dialog, exactly as it does for an order.

import type { McpCallParams, McpCallResult, McpToolInfo, McpToolsParams, VenueSendParams } from '~/connections/contract'
import { assertWriteAccess, connectionAccess } from '~/connections/credentials'
import { callServiceProxy, checkGraphqlResponse, serviceRestProvider } from './lib/serviceRest'
import type { MarketProvider, ProviderConnection } from './lib/types'

const checkResponse = checkGraphqlResponse('GitHub')

/** Tools whose name or description has every word of `query`. */
export function filterMcpTools(tools: McpToolInfo[], query: string | undefined): McpToolInfo[] {
  const words = (query ?? '').toLowerCase().split(/[\s_]+/).filter(Boolean)
  if (!words.length) return tools
  return tools.filter((t) => {
    const text = `${t.name} ${t.description}`.toLowerCase()
    return words.every((w) => text.includes(w))
  })
}

/** The tool list per connection: it changes rarely, and every mcpCall consults it. */
const TOOLS_TTL_MS = 10 * 60_000
const toolsCache = new Map<string, { at: number; tools: Promise<McpToolInfo[]> }>()

function connected(conn: ProviderConnection | null): ProviderConnection {
  if (!conn) throw new Error('Connect GitHub to use this data')
  return conn
}

/** The proxy's own reason: over HTTP/2 the thrown error's message is only a status code. */
async function call(body: Record<string, unknown>): Promise<unknown> {
  try {
    return await callServiceProxy('github', body)
  } catch (err) {
    const reason = (err as { data?: { statusMessage?: unknown } })?.data?.statusMessage
    throw typeof reason === 'string' && reason ? new Error(reason) : err
  }
}

async function listTools(conn: ProviderConnection): Promise<McpToolInfo[]> {
  // A read-only connection is never shown the tools it may not call.
  const write = connectionAccess(conn) !== 'read'
  const key = `${write}:${conn.apiKey}`
  const hit = toolsCache.get(key)
  if (hit && Date.now() - hit.at < TOOLS_TTL_MS) return hit.tools
  const tools = call({ apiKey: conn.apiKey, op: 'mcpTools', write }) as Promise<McpToolInfo[]>
  toolsCache.set(key, { at: Date.now(), tools })
  tools.catch(() => toolsCache.delete(key))
  return tools
}

export const github: MarketProvider = {
  ...serviceRestProvider({
    id: 'github',
    name: 'GitHub',
    description:
      "The user's GitHub: the full REST and GraphQL API and GitHub's own MCP tools. Read: ctx.data.venueGet({ provider: 'github', path: '/repos/<owner>/<repo>/pulls', params: { state: 'open', per_page: 50 } }); also '/user/repos', '/repos/<o>/<r>/issues', '/repos/<o>/<r>/commits', '/repos/<o>/<r>/actions/runs', '/notifications', '/search/issues' ({ q }). GraphQL query: path '/graphql', params.body = JSON.stringify({ query: '{ viewer { login } }' }). Change (the host asks the user to confirm each one): ctx.data.venueSend({ provider: 'github', method: 'POST', path: '/repos/<o>/<r>/issues', body: { title } }); GraphQL mutation: path '/graphql', body: { query, variables }. MCP: ctx.data.mcpTools({ provider: 'github', query: 'pull request' }) lists tools with their input schema, ctx.data.mcpCall({ provider: 'github', tool: 'list_issues', args: { owner, repo } }) → { data, text, resources }. Changes need the connection's Access set to read and write.",
    ping: { path: '/user' },
    checkResponse
  }),

  async restSend(params: VenueSendParams, conn: ProviderConnection | null): Promise<unknown> {
    const c = connected(conn)
    assertWriteAccess('GitHub', c)
    const res = await call({
      apiKey: c.apiKey,
      op: 'send',
      write: true,
      method: params.method,
      path: params.path,
      params: params.params,
      body: params.body
    })
    checkResponse(res)
    return res ?? null
  },

  async mcpTools(params: McpToolsParams, conn: ProviderConnection | null): Promise<McpToolInfo[]> {
    return filterMcpTools(await listTools(connected(conn)), params.query)
  },

  async mcpCall(params: McpCallParams, conn: ProviderConnection | null, opts = {}): Promise<McpCallResult> {
    const c = connected(conn)
    const write = opts.write === true
    if (write) assertWriteAccess('GitHub', c)
    return await call({ apiKey: c.apiKey, op: 'mcpCall', write, tool: params.tool, args: params.args ?? {} }) as McpCallResult
  }
}
