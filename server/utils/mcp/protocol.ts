// A minimal, stateless MCP server: JSON-RPC 2.0 over Streamable HTTP, answering
// every request with a single application/json body.
//
// Why not @modelcontextprotocol/sdk: its HTTP transport is built on Node's req/res
// (express, raw-body, cors, …) and its server keeps per-session state. This endpoint
// runs inside a Cloudflare Worker, one isolate per request, and needs neither — the
// spec lets a server answer a POST with plain JSON instead of an SSE stream, offer no
// GET stream (405) and issue no session id. What remains is small enough to own:
// initialize, ping, tools/list, tools/call, and the notifications a client may send.

export const MCP_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'] as const
export const LATEST_PROTOCOL_VERSION = MCP_PROTOCOL_VERSIONS[0]

export const JSONRPC = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internalError: -32603
} as const

export interface JsonRpcRequest {
  jsonrpc: '2.0'
  id?: string | number | null
  method: string
  params?: Record<string, unknown>
}

export type JsonRpcResponse =
  | { jsonrpc: '2.0', id: string | number | null, result: unknown }
  | { jsonrpc: '2.0', id: string | number | null, error: { code: number, message: string, data?: unknown } }

export interface ToolAnnotations {
  title?: string
  readOnlyHint?: boolean
  destructiveHint?: boolean
  idempotentHint?: boolean
  openWorldHint?: boolean
}

export interface ToolResult {
  content: { type: 'text', text: string }[]
  structuredContent?: Record<string, unknown>
  isError?: boolean
}

/** A tool's failure the MODEL should read (bad input, nothing found, out of credits):
 *  reported as an isError result, not a JSON-RPC error, per the spec. */
export class ToolError extends Error {}

export interface McpTool<Ctx> {
  name: string
  title: string
  description: string
  inputSchema: Record<string, unknown>
  annotations: ToolAnnotations
  run: (ctx: Ctx, args: Record<string, unknown>) => Promise<unknown>
}

export interface ServerInfo {
  name: string
  title: string
  version: string
  instructions: string
}

/** Cap what one tool result may put in the model's context. */
export const MAX_RESULT_CHARS = 60_000

export function toolResult(value: unknown): ToolResult {
  let text = typeof value === 'string' ? value : JSON.stringify(value, null, 2)
  if (text.length > MAX_RESULT_CHARS) text = `${text.slice(0, MAX_RESULT_CHARS)}\n… (truncated)`
  const structured = value && typeof value === 'object' && !Array.isArray(value) && text.length < MAX_RESULT_CHARS
    ? value as Record<string, unknown>
    : undefined
  return { content: [{ type: 'text', text }], ...(structured ? { structuredContent: structured } : {}) }
}

function ok(id: JsonRpcRequest['id'], result: unknown): JsonRpcResponse {
  return { jsonrpc: '2.0', id: id ?? null, result }
}

function fail(id: JsonRpcRequest['id'], code: number, message: string): JsonRpcResponse {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } }
}

export function isJsonRpcRequest(value: unknown): value is JsonRpcRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const v = value as Record<string, unknown>
  return v.jsonrpc === '2.0' && typeof v.method === 'string'
    && (v.params === undefined || (typeof v.params === 'object' && v.params !== null && !Array.isArray(v.params)))
}

/** The version this server answers with: the client's when we speak it, else ours. */
export function negotiateProtocolVersion(requested: unknown): string {
  return typeof requested === 'string' && (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
    ? requested
    : LATEST_PROTOCOL_VERSION
}

/**
 * Handle one JSON-RPC message. Resolves the response, or null for a notification
 * (no id), which the transport answers with 202 and no body.
 */
export async function handleMcpMessage<Ctx>(
  message: unknown,
  opts: { info: ServerInfo, tools: readonly McpTool<Ctx>[], ctx: () => Promise<Ctx>, onToolError?: (tool: string, err: unknown) => void }
): Promise<JsonRpcResponse | null> {
  if (!isJsonRpcRequest(message)) {
    const id = message && typeof message === 'object' && 'id' in message ? (message as { id?: JsonRpcRequest['id'] }).id : null
    return fail(id ?? null, JSONRPC.invalidRequest, 'Invalid JSON-RPC request')
  }
  const isNotification = message.id === undefined
  if (isNotification) return null

  const { id, method, params = {} } = message
  switch (method) {
    case 'initialize':
      return ok(id, {
        protocolVersion: negotiateProtocolVersion(params.protocolVersion),
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: opts.info.name, title: opts.info.title, version: opts.info.version },
        instructions: opts.info.instructions
      })
    case 'ping':
      return ok(id, {})
    case 'tools/list':
      return ok(id, {
        tools: opts.tools.map(t => ({
          name: t.name,
          title: t.title,
          description: t.description,
          inputSchema: t.inputSchema,
          annotations: { title: t.title, ...t.annotations }
        }))
      })
    case 'tools/call': {
      const name = params.name
      const tool = opts.tools.find(t => t.name === name)
      if (!tool) return fail(id, JSONRPC.invalidParams, `Unknown tool: ${String(name)}`)
      const rawArgs = params.arguments ?? {}
      if (typeof rawArgs !== 'object' || rawArgs === null || Array.isArray(rawArgs)) {
        return fail(id, JSONRPC.invalidParams, 'Tool arguments must be an object')
      }
      try {
        const value = await tool.run(await opts.ctx(), rawArgs as Record<string, unknown>)
        return ok(id, toolResult(value))
      } catch (err) {
        if (err instanceof ToolError) return ok(id, { content: [{ type: 'text', text: err.message }], isError: true })
        opts.onToolError?.(tool.name, err)
        return ok(id, { content: [{ type: 'text', text: 'This tool failed on the Nexow side. Try again in a moment.' }], isError: true })
      }
    }
    default:
      return fail(id, JSONRPC.methodNotFound, `Method not found: ${method}`)
  }
}
