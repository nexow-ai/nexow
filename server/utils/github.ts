// The half of GitHub that serviceRest.ts (read-only by construction) does not do: REST
// changes and GraphQL mutations, and GitHub's hosted MCP server.
//
// Two fixed hosts, the caller's own token, nothing stored. A change happens only when the
// caller says `write: true`, which each entry point sets after its own check: the widget
// bridge after the user confirms, a widget backend or agent when the connection's Access
// allows background changes. Without it, REST changes are refused here and the MCP server
// is asked for its read-only mode, so GitHub itself refuses a tool that would write.

import { createError } from 'h3'
import type { McpCallResult, McpToolInfo } from '~/connections/contract'
import { credentialRefusal, isUnsafePath } from './serviceRest'
import { LATEST_PROTOCOL_VERSION } from './mcp/protocol'

export const GITHUB_API = 'https://api.github.com'
/** Every toolset. https://github.com/github/github-mcp-server/blob/main/docs/remote-server.md */
export const GITHUB_MCP_URL = 'https://api.githubcopilot.com/mcp/x/all'

const SEND_METHODS = ['POST', 'PUT', 'PATCH', 'DELETE']
/** A committed file travels base64 in the body, so far above the read queries' cap. */
const MAX_SEND_CHARS = 5_000_000
const REST_TIMEOUT_MS = 15_000
const MCP_TIMEOUT_MS = 30_000
const MAX_TOOL_PAGES = 20

export interface GithubRequest {
  apiKey?: string
  op?: string
  write?: boolean
  method?: string
  path?: string
  params?: Record<string, string | number | boolean>
  body?: unknown
  tool?: string
  args?: Record<string, unknown>
}

function refuse(statusCode: number, statusMessage: string): never {
  throw createError({ statusCode, statusMessage })
}

function token(req: GithubRequest): string {
  const key = (req.apiKey ?? '').trim()
  if (!key) refuse(400, 'Missing GitHub token')
  return key
}

/** GitHub's own reason: `message`, plus what a 422 says about each field. */
function githubReason(status: number, data: unknown): string {
  if (status === 401 || status === 403) return credentialRefusal('GitHub', status, data)
  const d = (data && typeof data === 'object' ? data : {}) as { message?: unknown; errors?: unknown }
  const fields = (Array.isArray(d.errors) ? d.errors : [])
    .map((e: { message?: string; field?: string; code?: string } | string) =>
      typeof e === 'string' ? e : e?.message ?? [e?.field, e?.code].filter(Boolean).join(' '))
    .filter(Boolean)
  const hint = status === 404 ? ' — it does not exist, or this token cannot access it' : ''
  return `GitHub: ${String(d.message ?? `request failed (${status})`)}${fields.length ? ` (${fields.join('; ')})` : ''}${hint}`.slice(0, 400)
}

/** One REST change, or a GraphQL mutation. Null when GitHub answers no body (204). */
export async function githubSend(req: GithubRequest): Promise<unknown> {
  const apiKey = token(req)
  if (req.write !== true) refuse(403, 'GitHub changes need write access')
  const method = String(req.method ?? '').toUpperCase()
  if (!SEND_METHODS.includes(method)) refuse(400, `GitHub change method must be one of ${SEND_METHODS.join(', ')}`)
  const path = String(req.path ?? '')
  if (isUnsafePath(path, true)) refuse(400, 'Invalid GitHub path')
  const body = req.body === undefined || req.body === null ? undefined : JSON.stringify(req.body)
  if (body && body.length > MAX_SEND_CHARS) refuse(413, 'GitHub request body is too large')
  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(req.params ?? {})) {
    if (['string', 'number', 'boolean'].includes(typeof v)) qs.set(k, String(v))
  }
  try {
    const res = await $fetch<unknown>(`${GITHUB_API}${path}${qs.size ? `?${qs}` : ''}`, {
      method: method as 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'Nexow/1.0',
        ...(body ? { 'Content-Type': 'application/json' } : {})
      },
      body,
      // Never sent twice: a retried POST would open the issue again.
      retry: 0,
      timeout: REST_TIMEOUT_MS
    })
    return res ?? null
  } catch (err) {
    const e = err as { statusCode?: number; status?: number; data?: unknown }
    const status = e.statusCode ?? e.status
    if (!status) refuse(504, 'GitHub did not answer in time. The change may still have been made: check before trying again.')
    return refuse(status, githubReason(status, e.data))
  }
}

// ── MCP ──────────────────────────────────────────────────────────────────────

interface RpcResponse {
  id?: number | string | null
  result?: Record<string, unknown>
  error?: { message?: string }
}

/** The JSON-RPC answer to `id`, from a plain JSON body or an SSE stream. */
export function readRpcResponse(contentType: string, text: string, id: number): RpcResponse | null {
  if (!contentType.includes('text/event-stream')) return JSON.parse(text) as RpcResponse
  for (const event of text.split(/\r?\n\r?\n/)) {
    const data = event.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n')
    if (!data) continue
    const message = JSON.parse(data) as RpcResponse
    if (message.id === id && (message.result || message.error)) return message
  }
  return null
}

/** Open an MCP session and return its request function. */
// ponytail: a session per call (three round trips); keep the session id per token if latency matters.
async function openMcp(apiKey: string, write: boolean): Promise<(method: string, params: Record<string, unknown>) => Promise<Record<string, unknown>>> {
  const signal = AbortSignal.timeout(MCP_TIMEOUT_MS)
  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    'User-Agent': 'Nexow/1.0',
    ...(write ? {} : { 'X-MCP-Readonly': 'true' })
  }
  let nextId = 0
  const post = async (message: Record<string, unknown>): Promise<Response> => {
    let res: Response
    try {
      res = await fetch(GITHUB_MCP_URL, {
        method: 'POST',
        headers,
        body: JSON.stringify({ jsonrpc: '2.0', ...message }),
        redirect: 'manual',
        signal
      })
    } catch {
      return refuse(504, `GitHub MCP did not answer in time.${write ? ' A change may still have been made: check before trying again.' : ''}`)
    }
    if (!res.ok) {
      const text = (await res.text().catch(() => '')).trim().slice(0, 200)
      refuse(res.status >= 400 ? res.status : 502, res.status === 401 || res.status === 403
        ? credentialRefusal('GitHub MCP', res.status, { message: text })
        : `GitHub MCP: ${text || `request failed (${res.status})`}`)
    }
    return res
  }
  const request = async (method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const id = ++nextId
    const res = await post({ id, method, params })
    const session = res.headers.get('mcp-session-id')
    if (session) headers['Mcp-Session-Id'] = session
    let answer: RpcResponse | null = null
    try {
      answer = readRpcResponse(res.headers.get('content-type') ?? '', await res.text(), id)
    } catch {
      // Not JSON: reported below like an empty answer.
    }
    if (answer?.error) refuse(400, `GitHub MCP: ${String(answer.error.message ?? 'request failed').slice(0, 300)}`)
    if (!answer?.result) refuse(502, 'GitHub MCP sent an unreadable answer')
    return answer.result
  }
  const hello = await request('initialize', {
    protocolVersion: LATEST_PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: 'nexow', version: '1.0' }
  })
  if (typeof hello.protocolVersion === 'string') headers['MCP-Protocol-Version'] = hello.protocolVersion
  await post({ method: 'notifications/initialized' })
  return request
}

/** Every tool the token may use; without `write`, only the read-only ones. */
export async function githubMcpTools(req: GithubRequest): Promise<McpToolInfo[]> {
  const request = await openMcp(token(req), req.write === true)
  const tools: McpToolInfo[] = []
  let cursor: unknown
  for (let page = 0; page < MAX_TOOL_PAGES; page++) {
    const res = await request('tools/list', cursor ? { cursor } : {})
    for (const t of (Array.isArray(res.tools) ? res.tools : []) as Record<string, unknown>[]) {
      const hints = (t.annotations ?? {}) as { readOnlyHint?: unknown; destructiveHint?: unknown }
      // In read-only mode GitHub lists nothing else, whatever the annotations say.
      const readOnly = req.write !== true || hints.readOnlyHint === true
      tools.push({
        name: String(t.name ?? ''),
        description: String(t.description ?? ''),
        inputSchema: (t.inputSchema ?? {}) as Record<string, unknown>,
        readOnly,
        destructive: !readOnly && hints.destructiveHint === true
      })
    }
    cursor = res.nextCursor
    if (!cursor) break
  }
  return tools
}

export async function githubMcpCall(req: GithubRequest): Promise<McpCallResult> {
  const apiKey = token(req)
  const name = String(req.tool ?? '').trim()
  if (!name) refuse(400, 'mcpCall needs a tool name')
  const request = await openMcp(apiKey, req.write === true)
  const res = await request('tools/call', { name, arguments: req.args ?? {} })
  const content = (Array.isArray(res.content) ? res.content : []) as { type?: string; text?: string; resource?: McpCallResult['resources'][number] }[]
  const text = content.filter((c) => c.type === 'text').map((c) => c.text ?? '').join('\n')
  if (res.isError) refuse(422, `GitHub ${name}: ${text.trim().slice(0, 400) || 'the tool failed'}`)
  let data: unknown = res.structuredContent ?? null
  if (data === null) {
    try {
      data = JSON.parse(text)
    } catch {
      // Plain text: `text` carries it.
    }
  }
  return { data, text, resources: content.flatMap((c) => (c.type === 'resource' && c.resource ? [c.resource] : [])) }
}

/** The services route's GitHub operations beyond the shared read proxy. */
export function handleGithub(req: GithubRequest): Promise<unknown> {
  switch (req.op) {
    case 'send': return githubSend(req)
    case 'mcpTools': return githubMcpTools(req)
    case 'mcpCall': return githubMcpCall(req)
    default: return refuse(400, 'Unknown GitHub operation')
  }
}
