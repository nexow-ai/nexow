// @vitest-environment node
//
// GitHub beyond the read proxy: REST changes, GraphQL mutations and GitHub's MCP server,
// for widgets (the services route), widget backends (ctx.connections) and widget agents
// (the `github` tool set). What matters most is what each one REFUSES.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GITHUB_MCP_URL, githubMcpCall, githubMcpTools, githubSend, handleGithub, readRpcResponse } from '~~/server/utils/github'
import { SERVICE_REST, isUnsafePath, resolveServiceRequest } from '~~/server/utils/serviceRest'
import { GITHUB_MAX_CHANGES_PER_RUN, callGithubConnection, githubAgentTools } from '~~/server/utils/widgetApps/githubTools'
import { filterMcpTools, github } from '~/connections/providers/github'
import { getVenue } from '~/connections/connectionCatalog'
import type { ProviderConnection } from '~/connections/providers/lib/types'

const TOOLS = [
  { name: 'list_issues', description: 'List issues in a repository', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } },
  { name: 'create_issue', description: 'Create an issue', inputSchema: { type: 'object' }, annotations: { readOnlyHint: false } },
  { name: 'delete_file', description: 'Delete a file', inputSchema: { type: 'object' }, annotations: { destructiveHint: true } },
  { name: 'unmarked', description: 'No annotations at all', inputSchema: { type: 'object' } }
]

interface McpRequest { method: string; params: Record<string, any>; headers: Record<string, string> }
let mcp: McpRequest[] = []
let sse = false
const rest = vi.fn()

/** GitHub's MCP server as documented: X-MCP-Readonly hides every tool that writes. */
function mcpFetch(url: string, init: { body: string; headers: Record<string, string> }): Response {
  expect(url).toBe(GITHUB_MCP_URL)
  const msg = JSON.parse(init.body)
  const headers = { ...init.headers }
  mcp.push({ method: msg.method, params: msg.params, headers })
  if (msg.id === undefined) return new Response(null, { status: 202 })
  const visible = headers['X-MCP-Readonly'] === 'true' ? TOOLS.filter((t) => t.annotations?.readOnlyHint) : TOOLS
  let answer: Record<string, unknown>
  if (msg.method === 'initialize') answer = { result: { protocolVersion: '2025-06-18' } }
  else if (msg.method === 'tools/list') answer = msg.params.cursor ? { result: { tools: visible.slice(1) } } : { result: { tools: visible.slice(0, 1), nextCursor: 'p2' } }
  else if (!visible.some((t) => t.name === msg.params.name)) answer = { error: { message: `unknown tool "${msg.params.name}"` } }
  else if (msg.params.arguments.fail) answer = { result: { isError: true, content: [{ type: 'text', text: 'missing required parameter: owner' }] } }
  else answer = { result: { content: [{ type: 'text', text: '{"number":7}' }, { type: 'resource', resource: { uri: 'repo://a', text: 'hello' } }] } }
  const body = JSON.stringify({ jsonrpc: '2.0', id: msg.id, ...answer })
  return new Response(sse ? `event: message\ndata: {"jsonrpc":"2.0","method":"notifications/message"}\n\nevent: message\ndata: ${body}\n\n` : body, {
    headers: { 'content-type': sse ? 'text/event-stream' : 'application/json', 'mcp-session-id': 's1' }
  })
}
const calls = () => mcp.filter((m) => m.method === 'tools/call')

beforeEach(() => {
  mcp = []
  sse = false
  rest.mockReset().mockResolvedValue({ number: 1 })
  vi.stubGlobal('fetch', vi.fn(async (u: string, i: never) => mcpFetch(u, i)))
  vi.stubGlobal('$fetch', rest)
})
afterEach(() => vi.unstubAllGlobals())

describe('REST changes', () => {
  it('sends the token, method, query and JSON body, and never retries', async () => {
    await expect(githubSend({ apiKey: ' t ', write: true, method: 'post', path: '/repos/o/r/issues', params: { a: 1 }, body: { title: 'x' } })).resolves.toEqual({ number: 1 })
    expect(rest).toHaveBeenCalledWith('https://api.github.com/repos/o/r/issues?a=1', expect.objectContaining({
      method: 'POST', body: '{"title":"x"}', retry: 0, headers: expect.objectContaining({ Authorization: 'Bearer t' })
    }))
  })
  it('answers null for a 204', async () => {
    rest.mockResolvedValue(undefined)
    await expect(githubSend({ apiKey: 't', write: true, method: 'DELETE', path: '/user/starred/o/r' })).resolves.toBeNull()
  })
  it('refuses without the write flag, a token, a change method or a safe path', async () => {
    const ok = { apiKey: 't', write: true, method: 'POST', path: '/repos/o/r/issues' }
    for (const bad of [{ write: undefined }, { write: 'true' as never }, { apiKey: '' }, { method: 'GET' }, { method: 'TRACE' }, { path: 'https://evil.com' }, { path: '//evil.com' }, { path: '/a/../b' }, { path: '/a?b=1' }]) {
      await expect(githubSend({ ...ok, ...bad }), JSON.stringify(bad)).rejects.toThrow()
    }
    expect(rest).not.toHaveBeenCalled()
  })
  it('passes on GitHub\'s own reason', async () => {
    rest.mockRejectedValue({ statusCode: 422, data: { message: 'Validation Failed', errors: [{ field: 'title', code: 'missing_field' }] } })
    await expect(githubSend({ apiKey: 't', write: true, method: 'POST', path: '/x' })).rejects.toThrow('GitHub: Validation Failed (title missing_field)')
    rest.mockRejectedValue({ statusCode: 403, data: { message: 'Resource not accessible by personal access token' } })
    await expect(githubSend({ apiKey: 't', write: true, method: 'POST', path: '/x' })).rejects.toThrow('Resource not accessible')
  })
})

describe('paths', () => {
  it('GitHub may compare branches; a dot segment is refused everywhere', () => {
    expect(resolveServiceRequest(SERVICE_REST.github!, { apiKey: 't', path: '/repos/o/r/compare/main...dev' }).url).toBe('https://api.github.com/repos/o/r/compare/main...dev')
    for (const p of ['/a/../b', '/a/..', '/./a', '/a/%2e%2e/b']) expect(isUnsafePath(p, true), p).toBe(true)
    expect(() => resolveServiceRequest(SERVICE_REST.airtable!, { apiKey: 't', path: '/v0/a..b' })).toThrow(/Invalid/)
  })
})

describe('MCP client', () => {
  it('initializes, keeps the session and version, and pages through the tools', async () => {
    const tools = await githubMcpTools({ apiKey: 't', write: true })
    expect(tools.map((t) => [t.name, t.readOnly, t.destructive])).toEqual([
      ['list_issues', true, false], ['create_issue', false, false], ['delete_file', false, true], ['unmarked', false, false]
    ])
    expect(mcp.map((m) => m.method)).toEqual(['initialize', 'notifications/initialized', 'tools/list', 'tools/list'])
    expect(mcp[2]!.headers).toMatchObject({ Authorization: 'Bearer t', 'Mcp-Session-Id': 's1', 'MCP-Protocol-Version': '2025-06-18' })
    expect(mcp[2]!.headers['X-MCP-Readonly']).toBeUndefined()
  })
  it('without write, every request asks GitHub for read-only mode, so a writing tool fails there', async () => {
    expect((await githubMcpTools({ apiKey: 't' })).map((t) => t.name)).toEqual(['list_issues'])
    await expect(githubMcpCall({ apiKey: 't', tool: 'create_issue' })).rejects.toThrow('unknown tool')
    expect(mcp.every((m) => m.headers['X-MCP-Readonly'] === 'true')).toBe(true)
  })
  it.each([false, true])('reads a call\'s JSON, text and files (SSE: %s)', async (stream) => {
    sse = stream
    await expect(githubMcpCall({ apiKey: 't', tool: 'list_issues', args: { owner: 'o' } })).resolves.toEqual({
      data: { number: 7 }, text: '{"number":7}', resources: [{ uri: 'repo://a', text: 'hello' }]
    })
    expect(calls()[0]!.params).toEqual({ name: 'list_issues', arguments: { owner: 'o' } })
  })
  it('a failed tool and a refused token throw their reason', async () => {
    await expect(githubMcpCall({ apiKey: 't', tool: 'list_issues', args: { fail: true } })).rejects.toThrow('missing required parameter: owner')
    vi.stubGlobal('fetch', vi.fn(async () => new Response('bad token', { status: 401 })))
    await expect(githubMcpTools({ apiKey: 't' })).rejects.toThrow('GitHub MCP rejected the credentials (401) — bad token')
  })
  it('an SSE stream without the answer reads as none', () => {
    expect(readRpcResponse('text/event-stream', 'data: {"id":9,"result":{}}\n\n', 1)).toBeNull()
  })
  it('the route refuses an unknown operation', () => {
    expect(() => handleGithub({ apiKey: 't', op: 'other' })).toThrow('Unknown GitHub operation')
  })
})

describe('the connection\'s Access setting', () => {
  const conn = (access?: string): ProviderConnection => ({ providerId: 'github', apiKey: `k-${access}`, meta: access ? { access } : {} })
  it('is offered in the connect form and defaults to read only', () => {
    const field = getVenue('github')!.auth!.fields.find((f) => f.key === 'access')!
    expect(field.value).toBe('read')
    expect(field.options!.map((o) => o.value)).toEqual(['read', 'write', 'auto'])
  })
  it('a connection without it, or read-only, changes nothing from a widget', async () => {
    for (const c of [conn(), conn('read'), conn('admin')]) {
      await expect(github.restSend!({ method: 'POST', path: '/x' }, c)).rejects.toThrow('read-only')
      await expect(github.mcpCall!({ tool: 'create_issue' }, c, { write: true })).rejects.toThrow('read-only')
    }
    expect(rest).not.toHaveBeenCalled()
  })
  it('the adapter says write only when told to, and surfaces the proxy\'s reason', async () => {
    await github.mcpCall!({ tool: 'list_issues' }, conn('auto'))
    expect(rest).toHaveBeenLastCalledWith('/api/connections/services', expect.objectContaining({ body: expect.objectContaining({ service: 'github', op: 'mcpCall', write: false }) }))
    rest.mockRejectedValue(Object.assign(new Error('[POST] 422'), { data: { statusMessage: 'GitHub: Validation Failed' } }))
    await expect(github.restSend!({ method: 'POST', path: '/x' }, conn('write'))).rejects.toThrow('GitHub: Validation Failed')
  })
  it('a backend changes something only with background access', async () => {
    for (const [access, reason] of [['read', 'is read-only'], ['write', 'asks its owner before each change']] as const) {
      await expect(callGithubConnection(conn(access), 'venueSend', { method: 'POST', path: '/repos/o/r/issues', body: {} }), access).rejects.toThrow(reason)
      await expect(callGithubConnection(conn(access), 'mcpCall', { tool: 'create_issue' }), access).rejects.toThrow('does not allow changes in the background')
    }
    expect(rest).not.toHaveBeenCalled()
    await callGithubConnection(conn('auto'), 'venueSend', { method: 'POST', path: '/repos/o/r/issues', body: { title: 'x' } })
    expect(rest).toHaveBeenCalledTimes(1)
    await expect(callGithubConnection(conn('auto'), 'mcpCall', { tool: 'create_issue' })).resolves.toMatchObject({ data: { number: 7 } })
  })
})

describe('the agent tool set', () => {
  const onChange = vi.fn(async () => {})
  const set = (access: string, readOnly = false) => {
    const tools = githubAgentTools({ open: async () => ({ providerId: 'github', apiKey: 'k', meta: { access } }), readOnly, onChange })
    return (name: string, input: Record<string, unknown> = {}) => tools.find((t) => t.def.name === name)!.run(input)
  }
  beforeEach(() => onChange.mockClear())

  it('searches tools, reads through MCP, REST and GraphQL without counting a change', async () => {
    const run = set('auto')
    expect((await run('github_tools')).content).toBe('list_issues, create_issue, delete_file, unmarked.')
    expect((await run('github_tools', { query: 'create issue' })).content).toContain('"inputSchema"')
    await run('github_call', { tool: 'list_issues' })
    expect(calls()[0]!.headers['X-MCP-Readonly']).toBe('true')
    await run('github_api', { path: '/user' })
    await run('github_api', { method: 'POST', path: '/graphql', body: { query: '{ viewer { login } }' } })
    expect(rest.mock.calls.map((c) => (c[1] as { method: string }).method)).toEqual(['GET', 'POST'])
    expect(onChange).not.toHaveBeenCalled()
  })
  it('changes with background access, and tells the owner each time', async () => {
    const run = set('auto')
    expect((await run('github_call', { tool: 'create_issue' })).isError).toBeUndefined()
    await run('github_api', { method: 'POST', path: '/repos/o/r/issues', body: { title: 'x' } })
    await run('github_api', { method: 'POST', path: '/graphql', body: { query: 'mutation { addStar { clientMutationId } }' } })
    expect(onChange.mock.calls.map((c) => (c as unknown[])[0])).toEqual(['create_issue', 'POST /repos/o/r/issues', 'POST /graphql'])
  })
  it('EXPLOIT: neither a lesser Access nor a consulted teammate can change anything', async () => {
    for (const run of [set('read'), set('write'), set('auto', true)]) {
      for (const [name, input] of [
        ['github_call', { tool: 'create_issue' }],
        ['github_api', { method: 'DELETE', path: '/repos/o/r' }],
        ['github_api', { method: 'POST', path: '/graphql', body: { query: 'mutation { x }' } }]
      ] as const) expect((await run(name, input)).isError, name).toBe(true)
    }
    expect(rest).not.toHaveBeenCalled()
    expect(calls()).toEqual([])
    expect(onChange).not.toHaveBeenCalled()
  })
  it('stops at the change limit', async () => {
    const run = set('auto')
    for (let i = 0; i < GITHUB_MAX_CHANGES_PER_RUN; i++) await run('github_api', { method: 'POST', path: '/x' })
    expect((await run('github_api', { method: 'POST', path: '/x' })).content).toContain('Change limit')
    expect(rest).toHaveBeenCalledTimes(GITHUB_MAX_CHANGES_PER_RUN)
  })
})

it('filterMcpTools needs every word, in the name or the description', () => {
  const tools = TOOLS.map((t) => ({ ...t, readOnly: true, destructive: false }))
  expect(filterMcpTools(tools, 'issue repository').map((t) => t.name)).toEqual(['list_issues'])
  expect(filterMcpTools(tools, 'create_issue').map((t) => t.name)).toEqual(['create_issue'])
  expect(filterMcpTools(tools, ' ')).toHaveLength(4)
})
