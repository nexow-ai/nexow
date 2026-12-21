// The ONE agent loop a widget app runs — `ctx.ai.agent`'s ad-hoc calls and the declared
// agents of app.json `agents` (declaredAgents.ts) alike, so credits, grants, the trading
// gate and trade announcements cannot drift between them.
//
//   * built-in tool sets by name — 'market' | 'account' | 'db' | 'trading' — served by
//     the server data executor over the deployer's connections (declared ids only).
//   * 'github' — GitHub's API and MCP tools over a declared connection (githubTools.ts).
//   * the app's own backend tools (`manifest.tools`), each executed by invoking the
//     deployment's `/tool/<name>` handler with a depth+1 token — so a tool may itself
//     call ctx.ai once more and no further (the gate refuses depth 2).
//   * extra tools the caller hands in (a declared agent's `consult_<sibling>`).
//
// TRADING needs two yeses: the author's (`permissions.trading.unattended`, checked when
// the request is parsed) and the owner's — the auto-trade consent they gave behind the
// trade & risk warning for this widget (WidgetRecord.autoTrade). Without the owner's, the
// trading set is withheld and the agent is told so; it still runs and reports. Every
// order that goes out is announced: a Notices row and a push, both naming the widget.

import type { H3Event } from 'h3'
import type { Json } from '~/types/database.types'
import { runCopilotAgentLoop, type AnthropicLike, type LoopEvent, type ToolDef, type ToolExecutor, type ToolResult } from '~/copilot/copilotAgentLoop'
import { agentClientTools, agentServerTools, makeAgentExecutor } from '~/agents/agentTools'
import { AGENT_MAX_ORDERS_PER_RUN, capMemoryText, clampMaxOrders, type AgentDeploySpec, type AgentToolsConfig, type ToolGrants } from '~/agents/deployContract'
import { AGENT_RUN_MAX_TOKENS } from '~/agents/runContract'
import { tradeNoticeInput } from '~/account/tradeNotice'
import { cachedSystem } from '~/codegen/config'
import { addUsage, totalTokens, zeroUsage, type TokenUsage } from '~/codegen/usage'
import { estimateTokens, openCreditGateForUser } from '../billing/credits'
import { AI_PROVIDER_RATE_LIMITED, AI_PROVIDER_UNAVAILABLE, upstreamAiError } from '../aiProviderError'
import { makeServerDataExecutor, type ServerTrade } from '../agentData'
import { announceToOwner, widgetNoticeUrl } from '../notices'
import { activityInvocationDetails, logWidgetActivity } from '../widgetActivity'
import { backendToolDef, bumpWidgetAppAiUsage, deployerModelClient, pauseDeploymentForCredits, recordWidgetAppUsageDoc, WA_AGENT_TIMEOUT_MS } from './ai'
import { NEXOW_SOURCE, parseModelRef } from '~/ai/models'
import { RATE_BUCKET, hitSharedRateLimit } from '../sharedRateLimit'
import type { RateLimitState } from '../rateLimit'
import { WA_STEP_BUDGET_MS, appTable, invokeDeployment, runStatusOf, widgetTradeConsent } from './deployments'
import { WaRefusal, type WaInvocation } from './waAuth'
import { githubAgentTools } from './githubTools'
import { openAccountConnection } from './ownerConnections'
import { adapterConnection } from '../venueAccount'
import { platformClient } from '../platformAi'

const TOOL_RESULT_MAX_CHARS = 6000

/** Agent runs on the deployer's own key, per deployment per hour (shared with ai.chat's). */
const BYOK_LIMIT = 300
const BYOK_WINDOW_MS = 3_600_000
const byokFallback = new Map<string, RateLimitState>()

/** What the agent is told when it asked for trading the owner has not allowed. */
export const TRADING_OFF_NOTE = 'Trading is OFF for this widget: its owner has not allowed auto-trading yet, so you have no order tools. Analyse as usual and say plainly which orders you would have placed and why.'

function capJson(value: unknown): string {
  let s: string
  try {
    s = JSON.stringify(value)
  } catch {
    s = String(value)
  }
  return s.length > TOOL_RESULT_MAX_CHARS ? `${s.slice(0, TOOL_RESULT_MAX_CHARS)}… (truncated)` : s
}

/** Up to three scalar fields of a signal's payload, for the notice line. */
function signalLine(payload: Record<string, unknown>): string | undefined {
  const parts = Object.entries(payload ?? {})
    .filter(([, v]) => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')
    .slice(0, 3)
    .map(([k, v]) => `${k}: ${v}`)
  return parts.length ? parts.join(', ') : undefined
}

export interface AppAgentRequest {
  model: string
  /** The composed system prompt (instructions, memory, team). */
  system: string
  kickoff: string
  builtin: ReadonlySet<string>
  backendTools: readonly string[]
  /** The memory text the run starts from; null offers no memory tools. */
  memory: string | null
  maxRounds: number
  dbConnectionId?: string
  brokerConnectionId?: string
  githubConnectionId?: string
  /** A consulted agent reads GitHub only, whatever the connection allows. */
  githubReadOnly?: boolean
  /** Extra client tools, run in this process (a declared agent's consults). */
  extraTools?: ReadonlyArray<{ def: ToolDef; run: (input: Record<string, unknown>) => Promise<ToolResult> }>
  /** The declared agent running, for the activity label and the trade notices. */
  agent?: { key: string; name: string } | null
  /** One clock for the whole request — a declared agent and the siblings it consults. */
  signal: AbortSignal
  onEvent?: (ev: LoopEvent) => void
}

export interface AppAgentOutcome {
  text: string
  rounds: number
  usage: TokenUsage
  memoryText: string
  memoryWritten: boolean
  toolCalls: string[]
  /** Set when the loop failed part-way; the tokens it spent were still settled. */
  failure: WaRefusal | null
  /** Trading was asked for and withheld: the owner has not allowed auto-trading. */
  tradingOff: boolean
}

/** The agents' tool config for this request — the structure agentTools.ts composes
 *  defs from and re-checks grants against. */
function toolsConfig(builtin: ReadonlySet<string>, req: AppAgentRequest, ctx: WaInvocation): AgentToolsConfig {
  const ai = ctx.manifest.permissions?.ai
  const grants: ToolGrants = {
    web: !!ai && typeof ai === 'object' && ai.webSearch === true,
    market: builtin.has('market'),
    account: builtin.has('account'),
    db: builtin.has('db'),
    vector: false,
    social: false,
    widgets: false,
    signals: true,
    trading: builtin.has('trading')
  }
  // ponytail: the order cap is per LOOP. A declared agent's run is one loop (consults never
  // trade), but backend code calling ctx.ai.agent({ tools: ['trading'] }) N times in one job
  // gets N caps; count orders per invocation (payload.j) if code-driven trading needs a hard ceiling.
  return {
    grants,
    unattendedTrading: builtin.has('trading'),
    maxOrdersPerRun: clampMaxOrders(ctx.manifest.permissions?.trading?.maxOrdersPerRun ?? AGENT_MAX_ORDERS_PER_RUN),
    dbConnectionId: req.dbConnectionId,
    brokerConnectionId: req.brokerConnectionId
  }
}

export async function runAppAgent(ctx: WaInvocation, event: H3Event, apiKey: string, req: AppAgentRequest): Promise<AppAgentOutcome> {
  const { deployment, manifest, payload, userId, supabase } = ctx

  const builtin = new Set(req.builtin)
  let system = req.system
  let tradingOff = false
  // One head read: the owner's consent, and the widget's own title every notice names.
  const head = await widgetTradeConsent(supabase, deployment)
  const widgetTitle = head.title ?? manifest.name
  if (builtin.has('trading') && !head.allowed) {
    builtin.delete('trading')
    tradingOff = true
    system = `${system}\n\n${TRADING_OFF_NOTE}`
  }
  const cfg = toolsConfig(builtin, req, ctx)
  const label = `${manifest.name} · ${req.agent ? req.agent.name : 'ai.agent'}`

  // `<venue>:<model>`: the deployer's own key — no credits, the shared BYOK budget instead.
  const ref = parseModelRef(req.model)
  const own = ref.source !== NEXOW_SOURCE
  if (own) {
    const budget = await hitSharedRateLimit(supabase, RATE_BUCKET.widgetAppAiProvider, deployment.id, BYOK_LIMIT, BYOK_WINDOW_MS, byokFallback)
    if (!budget.allowed) throw new WaRefusal(429, `AI provider budget exhausted for this deployment — retry in ${budget.retryAfter}s`, 'rateLimited')
  }
  const client = own ? await deployerModelClient(supabase, userId, ref) : platformClient(apiKey) as unknown as AnthropicLike

  let gate: Pick<Awaited<ReturnType<typeof openCreditGateForUser>>, 'cappedMaxTokens' | 'finish'>
  try {
    gate = own ? { cappedMaxTokens: AGENT_RUN_MAX_TOKENS, finish: async () => null } : await openCreditGateForUser(userId, {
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
  const onTrade = async (trade: ServerTrade): Promise<void> => {
    const notice = tradeNoticeInput({
      widgetId: deployment.widget_id,
      widgetTitle,
      agent: req.agent?.name ?? null,
      venue: trade.venue,
      action: trade.action,
      symbol: trade.symbol,
      side: trade.side ?? null,
      units: trade.units ?? trade.result.units,
      status: trade.result.status,
      price: trade.result.price ?? null,
      reason: trade.result.reason ?? null,
      orderId: trade.result.orderId ?? null,
      auto: true,
      cloud: true
    })
    await announceToOwner(supabase, userId, { ...notice, meta: { ...notice.meta, deploymentId: deployment.id } }, {
      origin: 'server:widget-app',
      url: widgetNoticeUrl(deployment.widget_id),
      data: { deploymentId: deployment.id, source: 'trading' },
      event
    })
  }
  // makeServerDataExecutor reads only `spec.tools`; the rest of the agent spec is
  // the agents feature's own bookkeeping and has no analogue for an app.
  const dataExecutor = makeServerDataExecutor(supabase, userId, { tools: cfg } as unknown as AgentDeploySpec, { onTrade })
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
      // A 'notify' signal is the agent telling its owner something: it reaches them the way
      // ctx.notify does — Notices + push — or it would be a row nobody ever reads.
      if (delivery === 'notify') {
        await announceToOwner(supabase, userId, {
          level: 'info',
          kind: 'alert',
          source: 'widget-app',
          title: `${widgetTitle}${req.agent ? ` · ${req.agent.name}` : ''}: ${topic}`,
          description: signalLine(signalPayload),
          meta: { deploymentId: deployment.id, app: manifest.slug, topic, ...(req.agent ? { agent: req.agent.key } : {}) }
        }, { origin: 'server:widget-app', url: widgetNoticeUrl(deployment.widget_id), tag: `signal:${deployment.id}:${topic}`.slice(0, 64), event })
      }
    }
  })
  const githubId = builtin.has('github') ? req.githubConnectionId : undefined
  const githubTools = githubId
    ? githubAgentTools({
        readOnly: req.githubReadOnly === true,
        open: async () => {
          const conn = await openAccountConnection(supabase, userId, githubId)
          if (conn.providerId !== 'github') throw new Error(`connections.github is a '${conn.providerId}' connection, not GitHub`)
          return adapterConnection(conn, 'github')
        },
        // The owner was not there to see it, so it is told to them like a trade is.
        onChange: (action) => announceToOwner(supabase, userId, {
          level: 'info',
          kind: 'alert',
          source: 'widget-app',
          title: `${widgetTitle}${req.agent ? ` · ${req.agent.name}` : ''}: changed GitHub`,
          description: action,
          meta: { deploymentId: deployment.id, app: manifest.slug, ...(req.agent ? { agent: req.agent.key } : {}) }
        }, { origin: 'server:widget-app', url: widgetNoticeUrl(deployment.widget_id), tag: `github:${deployment.id}`, event })
      })
    : []
  const extraTools = [...githubTools, ...(req.extraTools ?? [])]
  const extras = new Map(extraTools.map((t) => [t.def.name, t.run]))
  const clientTools: ToolDef[] = [
    ...agentClientTools(cfg, { interactive: false, memory: req.memory !== null }),
    ...req.backendTools.map((name) => backendToolDef(name, manifest.tools![name]!)),
    ...extraTools.map((t) => t.def)
  ]

  // ---- the loop ---------------------------------------------------------------
  let usage: TokenUsage = zeroUsage()
  let text = ''
  let rounds = 0
  let failure: WaRefusal | null = null
  try {
    await runCopilotAgentLoop({
      client,
      model: own ? ref.model : req.model,
      maxTokens: Math.min(AGENT_RUN_MAX_TOKENS, gate.cappedMaxTokens),
      system: cachedSystem(system),
      messages: [{ role: 'user', content: req.kickoff }],
      serverTools: agentServerTools(cfg),
      clientTools,
      executeTool: (name, input, toolUseId) => {
        if (toolCalls.length < 50) toolCalls.push(name)
        const extra = extras.get(name)
        return extra ? extra(input) : executeTool(name, input, toolUseId)
      },
      onEvent: (ev) => {
        if (ev.kind === 'text-delta') text += ev.delta
        req.onEvent?.(ev)
      },
      onUsage: (u) => {
        usage = addUsage(usage, u)
        rounds += 1
      },
      maxRounds: req.maxRounds,
      signal: req.signal
    })
  } catch (err) {
    if (req.signal.aborted) {
      failure = new WaRefusal(200, `agent timed out after ${Math.round(WA_AGENT_TIMEOUT_MS / 1000)}s`, 'timeout')
    } else {
      const mapped = upstreamAiError(err, '_wa/ai/agent') as { statusMessage?: string; message: string }
      const marker = mapped.statusMessage === AI_PROVIDER_UNAVAILABLE || mapped.statusMessage === AI_PROVIDER_RATE_LIMITED ? mapped.statusMessage : null
      failure = new WaRefusal(200, marker ?? (err instanceof Error ? err.message : String(err)), marker ? 'upstream' : 'agent')
    }
  } finally {
    // Settle REAL usage before anything else can fail.
    await gate.finish({
      usage,
      outChars: text.length,
      label,
      status: failure ? (failure.code === 'timeout' ? 'timeout' : 'error') : 'ok',
      details: {
        rounds,
        maxRounds: req.maxRounds,
        tools: toolCalls,
        trigger: payload.t,
        ...(req.agent ? { agent: req.agent.key } : {}),
        ...(tradingOff ? { tradingOff: true } : {}),
        ...(failure ? { error: failure.message.slice(0, 300) } : {}),
        ...(text ? { answer: text.slice(0, 500) } : {})
      }
    })
  }
  await bumpWidgetAppAiUsage(supabase, deployment, payload.t, totalTokens(usage))
  // Recorded even when the loop failed part-way: those tokens were spent.
  await recordWidgetAppUsageDoc(supabase, deployment, { model: req.model, usage, op: req.agent ? `agent.${req.agent.key}` : 'ai.agent', own })

  return { text, rounds, usage, memoryText, memoryWritten, toolCalls, failure, tradingOff }
}
