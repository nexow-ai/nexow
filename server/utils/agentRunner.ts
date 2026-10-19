// The deployed-agent run engine — the server half of the Agents feature. The
// agents:tick sweep claims a due agent_deployments row (optimistic claim + lease,
// the widget_build_jobs discipline: an agent run is a minutes-long PAID LLM loop,
// so a double-claim is a double charge) and this module runs it end-to-end:
//
//   validate snapshot → credit gate → the SAME runCopilotAgentLoop the browser
//   uses, with the server-safe tool executor → persist an agent_runs record (+ a
//   replicated usage doc) → advance next_run_at.
//
// Never throws for a run-level failure — every model/tool/timeout failure settles
// into a status='error' run with the schedule advanced, because a scheduled agent
// has a next slot anyway. Only an infrastructure error (a DB write failing)
// propagates, leaving the lease to expire so the sweep retries; the attempts cap
// then bounds how often a chronically dying claim is retried.

import Anthropic from '@anthropic-ai/sdk'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database, Json } from '~/types/database.types'
import { runCopilotAgentLoop, type AnthropicLike, type LoopEvent } from '~/copilot/copilotAgentLoop'
import { agentClientTools, agentServerTools, makeAgentExecutor } from '~/agents/agentTools'
import {
  AGENT_DEPLOY_MAX_ROUNDS,
  agentFromDeploySpec,
  cadenceToMs,
  capMemoryText,
  validateAgentDeploySpec,
  type AgentDeploySpec
} from '~/agents/deployContract'
import { AGENT_RUN_MAX_TOKENS, composeAgentSystemPrompt, type AgentRunEvent } from '~/agents/runContract'
import { pushToUser } from './pushSender'
import { summarizeSignalsForPush } from './botRunner'
import { cachedSystem } from '~/codegen/config'
import { addUsage, totalTokens, zeroUsage, type TokenUsage } from '~/codegen/usage'
import { makeServerDataExecutor } from './agentData'
import { AI_PROVIDER_RATE_LIMITED, AI_PROVIDER_UNAVAILABLE, upstreamAiError } from './aiProviderError'
import { estimateTokens, openCreditGateForUser } from './billing/credits'
import { CODEGEN_TIMEOUT_MS } from './requestGuards'

type Db = SupabaseClient<Database>
type DeploymentRow = Database['public']['Tables']['agent_deployments']['Row']

/** Wall clock for one deployed run (all rounds). */
export const AGENT_RUN_TIMEOUT_MS = CODEGEN_TIMEOUT_MS
/** The sweep's claim window. Comfortably exceeds the run timeout so a live run is
 *  never double-claimed; the heartbeat renews it for legitimately long runs. */
export const AGENT_LEASE_MS = AGENT_RUN_TIMEOUT_MS + 60_000

/** A malformed snapshot must not hot-loop the sweep; back off an hour. */
const BAD_SNAPSHOT_BACKOFF_MS = 3_600_000
const SUMMARY_MAX_CHARS = 4000
const EVENT_INPUT_MAX_CHARS = 500
const EVENT_RESULT_MAX_CHARS = 1000
const EVENTS_MAX_ENTRIES = 200
const EVENTS_MAX_JSON_CHARS = 64_000
const EVENT_TEXT_MAX_CHARS = 4000

function uid(): string {
  return crypto.randomUUID()
}

/** Record LoopEvents into a bounded AgentRunEvent timeline (the run card's data). */
export function makeRunEventRecorder() {
  const events: AgentRunEvent[] = []
  const byKey = new Map<string, AgentRunEvent>()
  let finalText = ''

  const push = (key: string, ev: AgentRunEvent) => {
    byKey.set(key, ev)
    if (events.length < EVENTS_MAX_ENTRIES) events.push(ev)
    return ev
  }

  const onEvent = (ev: LoopEvent): void => {
    switch (ev.kind) {
      case 'text-start':
        push(ev.blockKey, { id: uid(), type: 'text', text: '' })
        break
      case 'text-delta': {
        const e = byKey.get(ev.blockKey)
        if (e?.type === 'text' && e.text.length < EVENT_TEXT_MAX_CHARS) e.text += ev.delta
        finalText += ev.delta
        break
      }
      case 'search-start':
        push(ev.toolUseId, { id: uid(), type: 'search', status: 'running', query: ev.query, results: [] })
        break
      case 'search-result': {
        const e = byKey.get(ev.toolUseId) ?? push(ev.toolUseId, { id: uid(), type: 'search', status: 'running', query: ev.query, results: [] })
        if (e.type === 'search') {
          e.status = ev.error ? 'error' : 'done'
          e.results = ev.results.slice(0, 10)
        }
        break
      }
      case 'tool-start':
        push(ev.toolUseId, { id: uid(), type: 'tool', name: ev.name, status: 'running' })
        break
      // tool-run / tool-result create the entry when missing: a tool_use block
      // that only materialized in the FINAL message (no streamed block_start)
      // still ran and must not vanish from the record.
      case 'tool-run': {
        const e = byKey.get(ev.toolUseId) ?? push(ev.toolUseId, { id: uid(), type: 'tool', name: ev.name, status: 'running' })
        if (e.type === 'tool') {
          const json = JSON.stringify(ev.input ?? {})
          e.input = json.length > EVENT_INPUT_MAX_CHARS
            ? { note: `input truncated (${json.length} chars)` }
            : (ev.input ?? {})
        }
        break
      }
      case 'tool-result': {
        const e = byKey.get(ev.toolUseId) ?? push(ev.toolUseId, { id: uid(), type: 'tool', name: ev.name, status: 'running' })
        if (e.type === 'tool') {
          e.status = ev.result.isError ? 'error' : 'done'
          e.result = ev.result.content.slice(0, EVENT_RESULT_MAX_CHARS)
        }
        break
      }
      default:
        break
    }
  }

  /** The bounded, JSON-safe timeline (call once, at persist time). */
  const settled = (): Json => {
    let out = events
    if (JSON.stringify(out).length > EVENTS_MAX_JSON_CHARS) {
      // Drop text bodies first (the summary column carries the report), then clamp.
      out = out.map((e) => (e.type === 'text' ? { ...e, text: e.text.slice(0, 400) } : e))
      while (out.length > 20 && JSON.stringify(out).length > EVENTS_MAX_JSON_CHARS) {
        out = out.slice(0, out.length - 10)
      }
    }
    return JSON.parse(JSON.stringify(out)) as Json
  }

  return { onEvent, settled, text: () => finalText }
}

/** The run-record error text for a failed loop. Operator-side provider failures
 *  (out of funds, bad key, provider down) must not surface with the provider's
 *  own wording — "credit balance too low" reads as if the USER's Nexow credits
 *  were gone. upstreamAiError does the classification (and the loud server-side
 *  log the operator will actually see); we store its stable marker so the Runs
 *  timeline can phrase it honestly. Everything else keeps its diagnosable detail. */
function agentRunErrorText(err: unknown): string {
  const mapped = upstreamAiError(err, 'task:agents:tick') as { statusMessage?: string, message: string }
  if (mapped.statusMessage === AI_PROVIDER_UNAVAILABLE) return AI_PROVIDER_UNAVAILABLE
  if (mapped.statusMessage === AI_PROVIDER_RATE_LIMITED) return AI_PROVIDER_RATE_LIMITED
  return err instanceof Error ? err.message : String(err)
}

/** Read the agent's persistent memory doc ('' when absent). */
async function readMemoryDoc(db: Db, userId: string, agentId: string): Promise<string> {
  const { data } = await db
    .from('user_docs')
    .select('data, deleted')
    .eq('user_id', userId)
    .eq('collection', 'agent-memory')
    .eq('doc_id', agentId)
    .maybeSingle()
  if (!data || data.deleted) return ''
  const text = (data.data as { text?: unknown } | null)?.text
  return typeof text === 'string' ? text : ''
}

/** Upsert the memory doc with a server origin so every device's replicator pulls it. */
async function writeMemoryDoc(db: Db, userId: string, agentId: string, text: string): Promise<void> {
  const { error } = await db.from('user_docs').upsert(
    {
      user_id: userId,
      collection: 'agent-memory',
      doc_id: agentId,
      data: { id: agentId, text, updatedAt: Date.now() } as unknown as Json,
      deleted: false,
      origin: 'server:agent-run'
    },
    { onConflict: 'user_id,collection,doc_id' }
  )
  if (error) throw new Error(`memory write failed: ${error.message}`)
}

interface RunOutcome {
  status: 'ok' | 'error'
  summary: string
  events: Json
  usage: TokenUsage
  error?: string
  /** Pause the deployment instead of just advancing (credit exhaustion). */
  pauseReason?: 'credits'
}

/** Insert the run record + (when tokens were spent) a replicated usage doc, so
 *  Account → Usage matches the credit ledger for runs nobody watched. */
async function persistAgentRun(
  db: Db,
  row: DeploymentRow,
  spec: AgentDeploySpec | null,
  kind: 'scheduled' | 'manual',
  startedAtIso: string,
  durationMs: number,
  outcome: RunOutcome
): Promise<void> {
  const { error } = await db.from('agent_runs').insert({
    agent_id: row.id,
    user_id: row.user_id,
    kind,
    status: outcome.status,
    started_at: startedAtIso,
    finished_at: new Date().toISOString(),
    duration_ms: durationMs,
    model: spec?.model ?? null,
    summary: outcome.summary.slice(0, SUMMARY_MAX_CHARS) || null,
    events: outcome.events,
    usage: totalTokens(outcome.usage) > 0 ? (outcome.usage as unknown as Json) : null,
    error: outcome.error?.slice(0, 500) ?? null
  })
  if (error) throw new Error(`agent run insert failed: ${error.message}`)

  if (totalTokens(outcome.usage) > 0) {
    const usageId = uid()
    await db.from('user_docs').upsert(
      {
        user_id: row.user_id,
        collection: 'usage',
        doc_id: usageId,
        data: {
          id: usageId,
          time: Date.now(),
          kind: 'agent',
          // A deployed run always goes through the operator key + credits.
          mode: 'platform',
          model: spec?.model ?? '',
          label: (spec?.name ?? 'Agent').slice(0, 200),
          agentId: row.id,
          usage: outcome.usage
        } as unknown as Json,
        deleted: false,
        origin: 'server:agent-run'
      },
      { onConflict: 'user_id,collection,doc_id' }
    )
  }
}

/** Advance the schedule + last-run bookkeeping and release the lease. */
async function settleDeployment(
  db: Db,
  row: DeploymentRow,
  spec: AgentDeploySpec | null,
  startedAtIso: string,
  outcome: RunOutcome
): Promise<void> {
  const intervalMs = spec ? cadenceToMs(spec.cadence) : null
  const { error } = await db
    .from('agent_deployments')
    .update({
      next_run_at: spec
        ? (intervalMs ? new Date(Date.now() + intervalMs).toISOString() : null)
        : new Date(Date.now() + BAD_SNAPSHOT_BACKOFF_MS).toISOString(),
      attempts: 0,
      manual_requested: false,
      last_run_at: startedAtIso,
      last_status: outcome.status,
      last_error: outcome.error?.slice(0, 500) ?? null,
      lease_until: null,
      ...(outcome.pauseReason ? { enabled: false, pause_reason: outcome.pauseReason } : {})
    })
    .eq('id', row.id)
  if (error) throw new Error(`deployment settle failed: ${error.message}`)
}

/**
 * Run one claimed deployment end-to-end. Holds a lease heartbeat for the duration
 * (a run that legitimately outlives AGENT_LEASE_MS must not be re-claimed and
 * charged twice). Throws only on infrastructure failures — see the module header.
 */
export async function executeAgentRun(db: Db, row: DeploymentRow): Promise<void> {
  const heartbeat = setInterval(() => {
    void db
      .from('agent_deployments')
      .update({ lease_until: new Date(Date.now() + AGENT_LEASE_MS).toISOString() })
      .eq('id', row.id)
      .then(({ error }) => {
        if (error) console.warn('[agents:tick] lease renewal failed', row.id, error.message)
      })
  }, Math.max(15_000, Math.floor(AGENT_LEASE_MS / 3)))

  try {
    await runDeployment(db, row)
  } finally {
    clearInterval(heartbeat)
  }
}

async function runDeployment(db: Db, row: DeploymentRow): Promise<void> {
  const startedAtIso = new Date().toISOString()
  const t0 = Date.now()
  const kind: 'scheduled' | 'manual' = row.manual_requested ? 'manual' : 'scheduled'

  // A stored row is still untrusted input to an executor: re-validate on every run.
  const validated = validateAgentDeploySpec(row.snapshot)
  if (!validated.ok) {
    const outcome: RunOutcome = {
      status: 'error',
      summary: '',
      events: [] as unknown as Json,
      usage: zeroUsage(),
      error: `invalid deployment snapshot: ${validated.error} — re-deploy the agent`
    }
    await persistAgentRun(db, row, null, kind, startedAtIso, Date.now() - t0, outcome)
    await settleDeployment(db, row, null, startedAtIso, outcome)
    return
  }
  const spec = validated.spec

  const config = useRuntimeConfig() as { anthropicApiKey?: string }
  const apiKey = config.anthropicApiKey || process.env.NUXT_ANTHROPIC_API_KEY || process.env.ANTHROPIC_API_KEY
  if (!apiKey) throw new Error('Anthropic API key not configured')

  const agent = agentFromDeploySpec(spec)
  const memoryText = spec.memoryEnabled ? await readMemoryDoc(db, row.user_id, row.id) : ''
  const system = composeAgentSystemPrompt(agent, { interactive: false, memoryText, cfg: spec.tools })
  const kickoff = kind === 'manual'
    ? `Manual run requested by the user at ${startedAtIso}. Work your instructions with your tools, then finish with a concise report of what you found and did.`
    : `Scheduled run (${spec.cadence} cadence) at ${startedAtIso}. Work your instructions with your tools, then finish with a concise report of what you found and did.`

  // Reserve credits before spending the operator's key. A 402 auto-pauses the
  // deployment (honest, no hourly error spam) with a one-click resume after top-up.
  let gate: Awaited<ReturnType<typeof openCreditGateForUser>>
  try {
    gate = await openCreditGateForUser(row.user_id, {
      model: spec.model,
      maxTokens: AGENT_RUN_MAX_TOKENS,
      inputCap: estimateTokens(system.length + kickoff.length),
      rounds: AGENT_DEPLOY_MAX_ROUNDS,
      kind: 'agent',
      route: 'task:agents:tick'
    })
  } catch (err) {
    const statusCode = (err as { statusCode?: number })?.statusCode
    if (statusCode === 402) {
      const outcome: RunOutcome = {
        status: 'error',
        summary: '',
        events: [] as unknown as Json,
        usage: zeroUsage(),
        error: 'insufficient-credits',
        pauseReason: 'credits'
      }
      await persistAgentRun(db, row, spec, kind, startedAtIso, Date.now() - t0, outcome)
      await settleDeployment(db, row, spec, startedAtIso, outcome)
      return
    }
    // Ledger unreachable etc. — leave the claim to the lease/attempts machinery.
    throw err
  }

  const recorder = makeRunEventRecorder()
  let usage = zeroUsage()
  let outChars = 0
  const ac = new AbortController()
  const timeout = setTimeout(() => ac.abort(), AGENT_RUN_TIMEOUT_MS)

  // Memory writes go straight to user_docs; keep the closure's view current so a
  // read-after-write inside one run sees its own note.
  let currentMemory = memoryText
  const executeTool = makeAgentExecutor(spec.tools, {
    delegate: makeServerDataExecutor(db, row.user_id, spec),
    readMemory: async () => currentMemory,
    writeMemory: async (mode, text) => {
      currentMemory = capMemoryText(mode === 'replace' ? text : currentMemory ? `${currentMemory}\n${text}` : text)
      await writeMemoryDoc(db, row.user_id, row.id, currentMemory)
      return currentMemory
    },
    emitSignal: async (topic, payload, delivery) => {
      const { error } = await db.from('agent_signals').insert({
        agent_id: row.id,
        user_id: row.user_id,
        topic,
        payload: payload as unknown as Json,
        delivery
      })
      if (error) throw new Error(`signal insert failed: ${error.message}`)
      // A 'notify' signal is aimed at a person, and a deployed agent runs on the
      // server whether or not the app is open — so it goes to the lock screen
      // too. Best-effort by design: the row above IS the delivery; push is the
      // extra that reaches a closed app, and it must not fail the run.
      if (delivery === 'notify') {
        await pushToUser(db, row.user_id, {
          title: agent.name.trim() || 'Agent alert',
          body: summarizeSignalsForPush([{ topic, payload }]),
          topic: 'alerts',
          tag: `agent:${row.id}`,
          url: '/?account=notices',
          data: { agentId: row.id }
        }).catch(() => {})
      }
    }
  })

  let outcome: RunOutcome
  try {
    await runCopilotAgentLoop({
      client: new Anthropic({ apiKey }) as unknown as AnthropicLike,
      model: spec.model,
      maxTokens: Math.min(AGENT_RUN_MAX_TOKENS, gate.cappedMaxTokens),
      system: cachedSystem(system),
      messages: [{ role: 'user', content: kickoff }],
      serverTools: agentServerTools(spec.tools),
      clientTools: agentClientTools(spec.tools, { interactive: false, memory: spec.memoryEnabled }),
      executeTool,
      onEvent: (ev) => {
        recorder.onEvent(ev)
        if (ev.kind === 'text-delta') outChars += ev.delta.length
      },
      onUsage: (u) => { usage = addUsage(usage, u) },
      maxRounds: AGENT_DEPLOY_MAX_ROUNDS,
      signal: ac.signal
    })
    outcome = {
      status: 'ok',
      summary: recorder.text(),
      events: recorder.settled(),
      usage
    }
  } catch (err) {
    outcome = {
      status: 'error',
      summary: recorder.text(),
      events: recorder.settled(),
      usage,
      error: ac.signal.aborted
        ? `run timed out after ${Math.round(AGENT_RUN_TIMEOUT_MS / 1000)}s`
        : agentRunErrorText(err)
    }
  } finally {
    clearTimeout(timeout)
    // Settle REAL usage before anything else — a persist failure below must not
    // leave the hold to expire as a full charge-less refund of spent tokens.
    await gate.finish({ usage, outChars, label: spec.name })
  }

  await persistAgentRun(db, row, spec, kind, startedAtIso, Date.now() - t0, outcome)
  await settleDeployment(db, row, spec, startedAtIso, outcome)
}
