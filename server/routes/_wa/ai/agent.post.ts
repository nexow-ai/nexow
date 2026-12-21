// POST /_wa/ai/agent — `ctx.ai.agent({ model?, instructions, kickoff, tools, connections?, memory?, maxRounds? })`
// or `ctx.ai.agent({ agent: '<key>', kickoff? })` for an agent declared in app.json `agents`.
//
// The loop itself — credits, tool sets, backend tools, the trading gate and the trade
// announcements — is server/utils/widgetApps/agentLoop.ts. This route parses the two
// request shapes:
//
//   * ad-hoc: the caller names the instructions and the tools. Connection ids come from
//     the request (`connections: { db?, broker?, github? }`) and must be declared in the manifest;
//     trading additionally needs permissions.trading.unattended. Memory is the caller's:
//     a `memory.text` comes in, memory_read/memory_write are offered, and whatever the
//     loop wrote comes back in `result.memory` for the backend to persist. The run is the
//     CALLER's — the job or api invocation that asked — so nothing is persisted here.
//   * declared: everything comes from the manifest, and the platform keeps the agent's
//     memory, its team and its run history (server/utils/widgetApps/declaredAgents.ts).
//
// Result: `{ text, rounds, usage, memory?: { text } }` (declared: `{ agent, text, rounds, usage, tradingOff }`).

import { defineEventHandler } from 'h3'
import { AGENT_TOOL_SETS, NAME_RE } from '~/widgets/apps/manifest'
import { WA_AGENT_TIMEOUT_MS, resolveWidgetAppModel, resolveWidgetAppRounds, widgetAppAnthropicKey } from '../../../utils/widgetApps/ai'
import { runAppAgent } from '../../../utils/widgetApps/agentLoop'
import { runDeclaredAgent } from '../../../utils/widgetApps/declaredAgents'
import { capMemoryText } from '~/agents/deployContract'
import { WaRefusal, defineWaRoute, type WaInvocation } from '../../../utils/widgetApps/waAuth'

const INSTRUCTIONS_MAX_CHARS = 16_000
const KICKOFF_MAX_CHARS = 16_000
const MEMORY_MAX_CHARS = 8000
const BUILTIN_SETS = new Set<string>(AGENT_TOOL_SETS)

interface AgentRequest {
  model: string
  instructions: string
  kickoff: string
  builtin: Set<string>
  backendTools: string[]
  memory: string | null
  maxRounds: number
  dbConnectionId?: string
  brokerConnectionId?: string
  githubConnectionId?: string
}

function parseAgentRequest(ctx: WaInvocation): AgentRequest {
  const { body, manifest } = ctx
  const req = body.req && typeof body.req === 'object' && !Array.isArray(body.req) ? (body.req as Record<string, unknown>) : {}
  const instructions = typeof req.instructions === 'string' ? req.instructions.trim() : ''
  if (!instructions) throw new WaRefusal(200, 'instructions are required', 'badRequest')
  if (instructions.length > INSTRUCTIONS_MAX_CHARS) throw new WaRefusal(200, `instructions exceed ${INSTRUCTIONS_MAX_CHARS} characters`, 'badRequest')
  const kickoff = typeof req.kickoff === 'string' && req.kickoff.trim() ? req.kickoff.trim() : 'Work your instructions with your tools, then finish with a concise report of what you found and did.'
  if (kickoff.length > KICKOFF_MAX_CHARS) throw new WaRefusal(200, `kickoff exceeds ${KICKOFF_MAX_CHARS} characters`, 'badRequest')

  const builtin = new Set<string>()
  const backendTools: string[] = []
  const tools = Array.isArray(req.tools) ? req.tools : []
  for (const t of tools) {
    if (typeof t !== 'string') throw new WaRefusal(200, 'tools must be an array of names', 'badRequest')
    if (BUILTIN_SETS.has(t)) {
      builtin.add(t)
    } else if (NAME_RE.test(t) && manifest.tools && Object.prototype.hasOwnProperty.call(manifest.tools, t)) {
      backendTools.push(t)
    } else {
      throw new WaRefusal(200, `tool "${t}" is neither a built-in set (${AGENT_TOOL_SETS.join(', ')}) nor declared in app.json "tools"`, 'badRequest')
    }
  }

  const declared = manifest.permissions?.connections ?? []
  const connections = req.connections && typeof req.connections === 'object' && !Array.isArray(req.connections) ? (req.connections as Record<string, unknown>) : {}
  const pickConnection = (key: string): string | undefined => {
    const id = connections[key]
    if (id === undefined || id === null) return undefined
    if (typeof id !== 'string' || !declared.includes(id)) {
      throw new WaRefusal(403, `connections.${key} "${String(id)}" is not declared in app.json permissions.connections`, 'forbidden')
    }
    return id
  }
  const dbConnectionId = pickConnection('db')
  const brokerConnectionId = pickConnection('broker')
  const githubConnectionId = pickConnection('github')
  if (builtin.has('github') && !githubConnectionId) throw new WaRefusal(200, 'the "github" tool set needs connections.github (a declared connection id)', 'badRequest')
  if (builtin.has('db') && !dbConnectionId) throw new WaRefusal(200, 'the "db" tool set needs connections.db (a declared connection id)', 'badRequest')
  if ((builtin.has('account') || builtin.has('trading')) && !brokerConnectionId) {
    throw new WaRefusal(200, 'the "account" / "trading" tool sets need connections.broker (a declared connection id)', 'badRequest')
  }
  if (builtin.has('trading') && manifest.permissions?.trading?.unattended !== true) {
    throw new WaRefusal(403, 'the "trading" tool set requires app.json permissions.trading.unattended: true', 'forbidden')
  }

  let memory: string | null = null
  if (req.memory !== undefined && req.memory !== null) {
    const m = req.memory && typeof req.memory === 'object' ? (req.memory as Record<string, unknown>) : null
    if (!m || (m.text !== undefined && typeof m.text !== 'string')) throw new WaRefusal(200, 'memory must be { text }', 'badRequest')
    memory = capMemoryText(typeof m.text === 'string' ? m.text : '').slice(0, MEMORY_MAX_CHARS)
  }

  return {
    model: resolveWidgetAppModel(manifest, req.model),
    instructions,
    kickoff,
    builtin,
    backendTools,
    memory,
    maxRounds: resolveWidgetAppRounds(manifest, req.maxRounds),
    dbConnectionId,
    brokerConnectionId,
    githubConnectionId
  }
}

export default defineEventHandler(defineWaRoute('ai/agent', async (ctx, event) => {
  const apiKey = widgetAppAnthropicKey(event)
  if (!apiKey) throw new WaRefusal(503, 'platform AI is not configured on this server', 'unavailable')

  const raw = ctx.body.req && typeof ctx.body.req === 'object' && !Array.isArray(ctx.body.req) ? (ctx.body.req as Record<string, unknown>) : {}
  if (raw.agent !== undefined) {
    if (typeof raw.agent !== 'string' || !NAME_RE.test(raw.agent)) throw new WaRefusal(200, 'agent must be the key of an agent declared in app.json "agents"', 'badRequest')
    const kickoff = typeof raw.kickoff === 'string' ? raw.kickoff.slice(0, KICKOFF_MAX_CHARS) : undefined
    return runDeclaredAgent(ctx, event, apiKey, raw.agent, { kickoff })
  }

  const req = parseAgentRequest(ctx)
  const system = req.memory !== null && req.memory
    ? `${req.instructions}\n\n## Your memory\n${req.memory}`
    : req.instructions
  const ac = new AbortController()
  const timeout = setTimeout(() => ac.abort(), WA_AGENT_TIMEOUT_MS)
  try {
    const out = await runAppAgent(ctx, event, apiKey, { ...req, system, signal: ac.signal })
    if (out.failure) throw out.failure
    return {
      text: out.text,
      rounds: out.rounds,
      usage: out.usage,
      ...(out.tradingOff ? { tradingOff: true } : {}),
      ...(out.memoryWritten ? { memory: { text: capMemoryText(out.memoryText) } } : {})
    }
  } finally {
    clearTimeout(timeout)
  }
}))
