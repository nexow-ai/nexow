// POST /_wa/ai/agent — `ctx.ai.agent({ model?, instructions, kickoff, tools, memory?, maxRounds? })`.
//
// The SAME tool loop deployed agents run (runCopilotAgentLoop, wired as
// agentRunner.ts wires it), under the deployer's credits, with two kinds of tools:
//
//   * built-in sets by name — 'market' | 'account' | 'db' | 'trading' — served by
//     the server data executor over the deployer's cloud connections. The
//     connection ids come from the request (`connections: { db?, broker? }`) and
//     must be declared in the manifest; trading additionally needs
//     permissions.trading.unattended, the same explicit opt-in agents require.
//   * the app's own backend tools (`manifest.tools`), each executed by invoking
//     the deployment's `/tool/<name>` handler with a depth+1 token — so a tool
//     may itself call ctx.ai once more and no further (the gate refuses depth 2).
//
// Memory is the caller's: a `memory.text` comes in, memory_read/memory_write are
// offered, and whatever the loop wrote comes back in `result.memory` for the
// backend to persist (ctx.state is right there). The run itself is the CALLER's —
// the job or api invocation that asked — so nothing is persisted here.
//
// Result: `{ text, rounds, usage, memory?: { text } }`.

import Anthropic from '@anthropic-ai/sdk'
import { defineEventHandler } from 'h3'
import type { Json } from '~/types/database.types'
import { runCopilotAgentLoop, type AnthropicLike, type ToolDef, type ToolExecutor, type ToolResult } from '~/copilot/copilotAgentLoop'
import { agentClientTools, agentServerTools, makeAgentExecutor } from '~/agents/agentTools'
import { AGENT_MAX_ORDERS_PER_RUN, capMemoryText, clampMaxOrders, type AgentDeploySpec, type AgentToolsConfig, type ToolGrants } from '~/agents/deployContract'
import { AGENT_RUN_MAX_TOKENS } from '~/agents/runContract'
import { cachedSystem } from '~/codegen/config'
import { addUsage, totalTokens, zeroUsage, type TokenUsage } from '~/codegen/usage'
import { NAME_RE } from '~/widgets/apps/manifest'
import { estimateTokens, openCreditGateForUser } from '../../../utils/billing/credits'
import { AI_PROVIDER_RATE_LIMITED, AI_PROVIDER_UNAVAILABLE, upstreamAiError } from '../../../utils/aiProviderError'
import { makeServerDataExecutor } from '../../../utils/agentData'
import {
  WA_AGENT_TIMEOUT_MS,
  backendToolDef,
  bumpWidgetAppAiUsage,
  recordWidgetAppUsageDoc,
  pauseDeploymentForCredits,
  resolveWidgetAppModel,
  resolveWidgetAppRounds,
  widgetAppAnthropicKey
} from '../../../utils/widgetApps/ai'
import { WA_STEP_BUDGET_MS, appTable, invokeDeployment, runStatusOf } from '../../../utils/widgetApps/deployments'
import { activityInvocationDetails, logWidgetActivity } from '../../../utils/widgetActivity'
import { WaRefusal, defineWaRoute, type WaInvocation } from '../../../utils/widgetApps/waAuth'

const INSTRUCTIONS_MAX_CHARS = 16_000
const KICKOFF_MAX_CHARS = 16_000
const MEMORY_MAX_CHARS = 8000
const TOOL_RESULT_MAX_CHARS = 6000
const BUILTIN_SETS = new Set(['market', 'account', 'db', 'trading'])

function capJson(value: unknown): string {
  let s: string
  try {
    s = JSON.stringify(value)
  } catch {
    s = String(value)
  }
  return s.length > TOOL_RESULT_MAX_CHARS ? `${s.slice(0, TOOL_RESULT_MAX_CHARS)}… (truncated)` : s
}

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
      throw new WaRefusal(200, `tool "${t}" is neither a built-in set (market, account, db, trading) nor declared in app.json "tools"`, 'badRequest')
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
    brokerConnectionId
  }
}

/** The agents' tool config for this request — the same structure agentTools.ts
 *  composes defs from and re-checks grants against. */
function toolsConfig(req: AgentRequest, ctx: WaInvocation): AgentToolsConfig {
  const grants: ToolGrants = {
    web: !!ctx.manifest.permissions?.ai && typeof ctx.manifest.permissions.ai === 'object' && ctx.manifest.permissions.ai.webSearch === true,
    market: req.builtin.has('market'),
    account: req.builtin.has('account'),
    db: req.builtin.has('db'),
    vector: false,
    social: false,
    widgets: false,
    signals: true,
    trading: req.builtin.has('trading')
  }
  return {
    grants,
    unattendedTrading: req.builtin.has('trading'),
    maxOrdersPerRun: clampMaxOrders(ctx.manifest.permissions?.trading?.maxOrdersPerRun ?? AGENT_MAX_ORDERS_PER_RUN),
    dbConnectionId: req.dbConnectionId,
    brokerConnectionId: req.brokerConnectionId
  }
}

export default defineEventHandler(defineWaRoute('ai/agent', async (ctx, event) => {
  const { deployment, manifest, payload, userId, supabase } = ctx
  const apiKey = widgetAppAnthropicKey(event)
  if (!apiKey) throw new WaRefusal(503, 'platform AI is not configured on this server', 'unavailable')

  const req = parseAgentRequest(ctx)
  const cfg = toolsConfig(req, ctx)
  const system = req.memory !== null && req.memory
    ? `${req.instructions}\n\n## Your memory\n${req.memory}`
    : req.instructions

  let gate: Awaited<ReturnType<typeof openCreditGateForUser>>
  try {
    gate = await openCreditGateForUser(userId, {
      model: req.model,
      maxTokens: AGENT_RUN_MAX_TOKENS,
      inputCap: estimateTokens(system.length + req.kickoff.length),
      rounds: req.maxRounds,
      kind: 'widget-app',
      route: '_wa/ai/agent',
      activity: {
        widgetId: deployment.widget_id,
        lineageId: deployment.lineage_id,
        deploymentId: deployment.id,
        invocationId: payload.j,
        kind: 'backend-agent',
        event
      }
    })
  } catch (err) {
    const statusCode = (err as { statusCode?: number })?.statusCode
    if (statusCode === 402) throw await pauseDeploymentForCredits(supabase, deployment)
    throw new WaRefusal(503, 'billing is temporarily unavailable', 'unavailable')
  }

  // ---- tools ------------------------------------------------------------------
  // makeServerDataExecutor reads only `spec.tools`; the rest of the agent spec is
  // the agents feature's own bookkeeping and has no analogue for an app.
  const dataExecutor = makeServerDataExecutor(supabase, userId, { tools: cfg } as unknown as AgentDeploySpec)
  const cloudflareEnv = (event.context as { cloudflare?: { env?: Record<string, unknown> } }).cloudflare?.env ?? null
  const backendSet = new Set(req.backendTools)
  const runBackendTool = async (name: string, input: Record<string, unknown>): Promise<ToolResult> => {
    const { envelope, durationMs, token } = await invokeDeployment({
      supabase,
      env: cloudflareEnv,
      deployment,
      kind: 'tool',
      name,
      trigger: 'tool',
      caller: { id: payload.c, role: payload.r },
      input,
      budget: { depth: payload.b.depth + 1 },
      deadlineMs: WA_STEP_BUDGET_MS
    })
    // The tool call in the widget's Stats tab, under the agent run that made it.
    logWidgetActivity({
      userId,
      widgetId: deployment.widget_id,
      lineageId: deployment.lineage_id,
      deploymentId: deployment.id,
      invocationId: token.j,
      parentInvocationId: payload.j,
      category: 'backend',
      kind: 'tool',
      name,
      status: runStatusOf(envelope),
      durationMs,
      waCalls: envelope.usage.waCalls,
      caller: { id: payload.c, role: payload.r },
      summary: envelope.ok ? null : envelope.error?.message ?? 'tool failed',
      details: activityInvocationDetails({ input }, envelope)
    }, { event })
    if (!envelope.ok) return { content: `Error: ${envelope.error?.message ?? 'tool failed'}`, isError: true }
    return { content: capJson(envelope.result ?? null), meta: envelope.result }
  }
  const delegate: ToolExecutor = async (name, input, toolUseId) =>
    backendSet.has(name) ? runBackendTool(name, input) : dataExecutor(name, input, toolUseId)
  /** Tool names in call order, for the run's activity row (capped). */
  const toolCalls: string[] = []

  let memoryText = req.memory ?? ''
  let memoryWritten = false
  const executeTool = makeAgentExecutor(cfg, {
    delegate,
    readMemory: async () => memoryText,
    writeMemory: async (mode, text) => {
      memoryText = capMemoryText(mode === 'replace' ? text : memoryText ? `${memoryText}\n${text}` : text)
      memoryWritten = true
      return memoryText
    },
    emitSignal: async (topic, signalPayload, delivery) => {
      const { error } = await appTable<{ deployment_id: string; user_id: string; topic: string; payload: Json; delivery: string }>(supabase, 'widget_app_signals')
        .insert({ deployment_id: deployment.id, user_id: userId, topic, payload: signalPayload as unknown as Json, delivery })
      if (error) throw new Error(`signal insert failed: ${error.message}`)
    }
  })
  const clientTools: ToolDef[] = [
    ...agentClientTools(cfg, { interactive: false, memory: req.memory !== null }),
    ...req.backendTools.map((name) => backendToolDef(name, manifest.tools![name]!))
  ]

  // ---- the loop ---------------------------------------------------------------
  let usage: TokenUsage = zeroUsage()
  let text = ''
  let rounds = 0
  const ac = new AbortController()
  const timeout = setTimeout(() => ac.abort(), WA_AGENT_TIMEOUT_MS)
  let failure: WaRefusal | null = null
  try {
    await runCopilotAgentLoop({
      client: new Anthropic({ apiKey }) as unknown as AnthropicLike,
      model: req.model,
      maxTokens: Math.min(AGENT_RUN_MAX_TOKENS, gate.cappedMaxTokens),
      system: cachedSystem(system),
      messages: [{ role: 'user', content: req.kickoff }],
      serverTools: agentServerTools(cfg),
      clientTools,
      executeTool: (name, input, toolUseId) => {
        if (toolCalls.length < 50) toolCalls.push(name)
        return executeTool(name, input, toolUseId)
      },
      onEvent: (ev) => {
        if (ev.kind === 'text-delta') text += ev.delta
      },
      onUsage: (u) => {
        usage = addUsage(usage, u)
        rounds += 1
      },
      maxRounds: req.maxRounds,
      signal: ac.signal
    })
  } catch (err) {
    if (ac.signal.aborted) {
      failure = new WaRefusal(200, `agent timed out after ${Math.round(WA_AGENT_TIMEOUT_MS / 1000)}s`, 'timeout')
    } else {
      const mapped = upstreamAiError(err, '_wa/ai/agent') as { statusMessage?: string; message: string }
      const marker = mapped.statusMessage === AI_PROVIDER_UNAVAILABLE || mapped.statusMessage === AI_PROVIDER_RATE_LIMITED ? mapped.statusMessage : null
      failure = new WaRefusal(200, marker ?? (err instanceof Error ? err.message : String(err)), marker ? 'upstream' : 'agent')
    }
  } finally {
    clearTimeout(timeout)
    // Settle REAL usage before anything else can fail.
    await gate.finish({
      usage,
      outChars: text.length,
      label: `${manifest.name} · ai.agent`,
      status: failure ? (failure.code === 'timeout' ? 'timeout' : 'error') : 'ok',
      details: {
        rounds,
        maxRounds: req.maxRounds,
        tools: toolCalls,
        trigger: payload.t,
        ...(failure ? { error: failure.message.slice(0, 300) } : {}),
        ...(text ? { answer: text.slice(0, 500) } : {})
      }
    })
  }
  await bumpWidgetAppAiUsage(supabase, deployment, payload.t, totalTokens(usage))
  // Recorded even when the loop failed part-way: those tokens were spent.
  await recordWidgetAppUsageDoc(supabase, deployment, { model: req.model, usage, op: 'ai.agent' })
  if (failure) throw failure

  return { text, rounds, usage, ...(memoryWritten ? { memory: { text: memoryText } } : {}) }
}))
