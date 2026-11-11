// The Nexow MCP endpoint: https://<origin>/mcp, the URL a user adds to Claude as a
// custom connector. Streamable HTTP, stateless, JSON responses — see
// server/utils/mcp/protocol.ts for the protocol and server/utils/mcp/auth.ts for
// how a request proves who it is.

import { createError, defineEventHandler, getRequestHeader, readRawBody, setResponseHeader, setResponseStatus, type H3Event } from 'h3'
import { requireMcpCaller } from '../utils/mcp/auth'
import { handleMcpMessage, JSONRPC, ToolError, type JsonRpcResponse } from '../utils/mcp/protocol'
import { MCP_TOOLS, type McpToolContext } from '../utils/mcp/tools'
import { serviceRoleClient } from '../utils/supabaseService'
import { hitSharedRateLimit, RATE_BUCKET } from '../utils/sharedRateLimit'
import { hasClearedSecondFactor, secondFactorHidesRows } from '../utils/sessionAal'
import type { RateLimitState } from '../utils/rateLimit'
import { appCloudflareEnv } from '../utils/widgetApps/appRoutes'

// Room for a full widget tree (300 000 source characters) once JSON-escaped.
const MAX_BODY_BYTES = 1024 * 1024
const CALLS_PER_MINUTE = 60
const fallbackRate = new Map<string, RateLimitState>()

const INSTRUCTIONS = [
  'Nexow is the user\'s workspace of live widgets arranged on dashboards (screens) inside workspaces.',
  'Start with list_widgets or list_workspaces to find ids, then read details with get_widget / get_widget_state.',
  'When the user asks for a widget, build it YOURSELF by default: read get_widget_authoring_guide (all pages) and one get_widget_example, then call create_widget_from_code, and fix any qualityIssues with update_widget_code. This costs no Nexow credits.',
  'Only use create_widget_from_prompt (Nexow builds it with the user\'s Nexow AI credits) when the widget needs the user\'s Nexow connections, when the user asks Nexow to build it, or after your own version failed — and say it costs Nexow credits first.',
  'Never publish a community post without the user confirming the exact text first.'
].join(' ')

function appVersion(): string {
  try {
    return String((useRuntimeConfig().public as { appVersion?: unknown }).appVersion ?? '') || '1.0.0'
  } catch {
    return '1.0.0'
  }
}

function rpcError(code: number, message: string): JsonRpcResponse {
  return { jsonrpc: '2.0', id: null, error: { code, message } }
}

async function handlePost(event: H3Event) {
  const declared = Number(getRequestHeader(event, 'content-length'))
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    throw createError({ statusCode: 413, statusMessage: 'Request body too large' })
  }

  // Authenticate before reading anything else: an unauthenticated client must get
  // the 401 + WWW-Authenticate that starts its OAuth flow, whatever it sent.
  const caller = await requireMcpCaller(event)

  const raw = await readRawBody(event, 'utf8')
  if (raw && raw.length > MAX_BODY_BYTES) throw createError({ statusCode: 413, statusMessage: 'Request body too large' })
  let message: unknown
  try {
    message = JSON.parse(raw ?? '')
  } catch {
    setResponseStatus(event, 400)
    return rpcError(JSONRPC.parseError, 'Parse error')
  }
  if (Array.isArray(message)) {
    setResponseStatus(event, 400)
    return rpcError(JSONRPC.invalidRequest, 'Batched requests are not supported')
  }

  const service = serviceRoleClient()
  const rate = await hitSharedRateLimit(service, RATE_BUCKET.mcpCall, `${caller.userId}:${caller.clientId}`, CALLS_PER_MINUTE, 60_000, fallbackRate)
  if (!rate.allowed) {
    setResponseHeader(event, 'retry-after', rate.retryAfter)
    throw createError({ statusCode: 429, statusMessage: 'Too many requests' })
  }

  // The second-factor gate is the DATABASE's (0101): a token from a session that
  // has not cleared the account's 2FA reads nothing. Say so once, plainly, instead
  // of letting every tool report an empty account.
  let ready: Promise<McpToolContext> | null = null
  const ctx = () => (ready ??= (async () => {
    if (!hasClearedSecondFactor(caller.claims) && await secondFactorHidesRows(caller.claims, service, caller.userId)) {
      throw new ToolError('This Nexow account uses two-factor authentication, and the connection was approved without the second factor. Remove the Nexow connector from your AI assistant (Claude, ChatGPT…), add it again, and complete the 2FA code when Nexow asks for it.')
    }
    return { userId: caller.userId, email: caller.email, clientId: caller.clientId, db: caller.db, service: () => service, env: appCloudflareEnv(event) }
  })())

  const response = await handleMcpMessage(message, {
    info: { name: 'nexow', title: 'Nexow', version: appVersion(), instructions: INSTRUCTIONS },
    tools: MCP_TOOLS,
    ctx,
    onToolError: (tool, err) => {
      // No arguments, no results, no token: only what is needed to find the bug.
      console.error('[mcp] tool failed', { tool, client: caller.clientId, error: err instanceof Error ? err.message : String(err) })
    }
  })
  if (!response) {
    setResponseStatus(event, 202)
    return ''
  }
  setResponseHeader(event, 'content-type', 'application/json')
  return response
}

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'cache-control', 'private, no-store')
  setResponseHeader(event, 'x-robots-tag', 'noindex, nofollow')
  switch (event.method) {
    case 'POST':
      return handlePost(event)
    case 'OPTIONS':
      setResponseStatus(event, 204)
      setResponseHeader(event, 'allow', 'POST, OPTIONS')
      return ''
    default:
      // No server-initiated SSE stream and no sessions to DELETE: the spec's answer
      // for a server that offers neither is 405.
      setResponseHeader(event, 'allow', 'POST, OPTIONS')
      throw createError({ statusCode: 405, statusMessage: 'Method Not Allowed' })
  }
})
