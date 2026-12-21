// A DECLARED agent's run — app.json `agents.<key>` — made by the platform.
//
// Reached through `/_wa/ai/agent` with `{ agent: '<key>' }`: from a scheduled agent's job
// (the prelude turns an `agent:<key>` job into exactly that call), from the Agents tab's
// Run now, or from backend code. So every declared run executes in the host's request
// context, where every venue adapter, the vault and push all work.
//
// What the platform adds over an ad-hoc ctx.ai.agent call is the agent's IDENTITY:
//   * memory — one row per agent in the host-reserved `_agents` collection, read into the
//     prompt and written back when the run changed it;
//   * a team — each `consults` sibling is offered as a `consult_<key>` tool that runs that
//     sibling inline, in parallel with other consults of the same round, under the same
//     clock. A consulted sibling answers from its own brief and memory with its read tools
//     only: it never trades, never changes GitHub and never consults further, so a run is
//     one order budget and one level deep;
//   * history — a widget_app_runs row (trigger 'agent') with the report, the step timeline,
//     the tokens and the model, which the Agents tab lists.

import type { H3Event } from 'h3'
import type { Json } from '~/types/database.types'
import type { ToolDef, ToolResult } from '~/copilot/copilotAgentLoop'
import type { TokenUsage } from '~/codegen/usage'
import { capMemoryText } from '~/agents/deployContract'
import {
  AGENT_MEMORY_COLLECTION,
  AGENT_TOOL_SETS,
  agentDisplayName,
  type AgentSpec,
  type AppManifest
} from '~/widgets/apps/manifest'
import { makeRunEventRecorder } from '../runEvents'
import { WA_AGENT_TIMEOUT_MS, ownerAgentModel, resolveWidgetAppModel, resolveWidgetAppRounds } from './ai'
import { runAppAgent, type AppAgentRequest } from './agentLoop'
import { deploymentLimits, recordRun, widgetAgentModels } from './deployments'
import { getAppRow, putAppRow } from './rows'
import { WaRefusal, type WaInvocation } from './waAuth'

const SUMMARY_MAX_CHARS = 4000
const QUESTION_MAX_CHARS = 4000
const DEFAULT_KICKOFF = 'Work your instructions with your tools, then finish with a concise report of what you found and did.'

export interface DeclaredAgentResult {
  agent: string
  text: string
  rounds: number
  usage: TokenUsage
  tradingOff: boolean
}

function isToolSet(t: string): boolean {
  return (AGENT_TOOL_SETS as readonly string[]).includes(t)
}

async function readMemory(ctx: WaInvocation, key: string, spec: AgentSpec): Promise<string | null> {
  if (spec.memory === false) return null
  const row = await getAppRow(ctx.supabase, ctx.deployment.id, AGENT_MEMORY_COLLECTION, key)
  return typeof row?.text === 'string' ? row.text : ''
}

/** The brief: instructions, the team it may consult, and its memory. */
function composeSystem(manifest: AppManifest, key: string, spec: AgentSpec, memory: string | null): string {
  const parts = [
    `You are "${agentDisplayName(key, spec)}", one of the agents of the "${manifest.name}" widget. No user is present: you run on a schedule or on request, and your final message is your report.`,
    spec.instructions.trim()
  ]
  const team = (spec.consults ?? []).filter((k) => manifest.agents?.[k])
  if (team.length) {
    parts.push(`## Your team\nAsk a teammate with its consult tool; ask several at once when their answers are independent.\n${team
      .map((k) => `- consult_${k}: ${agentDisplayName(k, manifest.agents![k]!)}`)
      .join('\n')}`)
  }
  if (memory) parts.push(`## Your memory\n${memory}`)
  return parts.join('\n\n')
}

/** The request one declared agent runs with. A consulted sibling gets `consulted: true`:
 *  no trading, no consults of its own, its memory read but never offered for writing. */
function agentRequest(
  ctx: WaInvocation,
  key: string,
  spec: AgentSpec,
  memory: string | null,
  kickoff: string,
  signal: AbortSignal,
  consulted: boolean,
  ownerPick?: string
): AppAgentRequest {
  const tools = spec.tools ?? []
  const builtin = new Set(tools.filter(isToolSet))
  if (consulted) builtin.delete('trading')
  return {
    // The owner's pick in the Agents tab wins over the manifest's.
    model: ownerAgentModel(ownerPick) ?? resolveWidgetAppModel(ctx.manifest, spec.model),
    system: composeSystem(ctx.manifest, key, consulted ? { ...spec, consults: [] } : spec, memory),
    kickoff,
    builtin,
    backendTools: tools.filter((t) => !isToolSet(t)),
    memory: consulted ? null : memory,
    maxRounds: resolveWidgetAppRounds(ctx.manifest, spec.maxRounds),
    dbConnectionId: spec.connections?.db,
    brokerConnectionId: spec.connections?.broker,
    githubConnectionId: spec.connections?.github,
    githubReadOnly: consulted,
    agent: { key, name: agentDisplayName(key, spec) },
    signal
  }
}

function consultTool(ctx: WaInvocation, event: H3Event, apiKey: string, key: string, signal: AbortSignal) {
  const spec = ctx.manifest.agents![key]!
  const def: ToolDef = {
    name: `consult_${key}`.slice(0, 64),
    description: `Ask your teammate "${agentDisplayName(key, spec)}" and get its answer. Its brief: ${spec.instructions.trim().slice(0, 300)}`,
    input_schema: {
      type: 'object',
      properties: { question: { type: 'string', description: 'What you need from it, with any context it needs.' } },
      required: ['question']
    }
  }
  const run = async (input: Record<string, unknown>): Promise<ToolResult> => {
    const question = typeof input.question === 'string' ? input.question.trim().slice(0, QUESTION_MAX_CHARS) : ''
    if (!question) return { content: 'consult needs a question.', isError: true }
    const [memory, picks] = await Promise.all([readMemory(ctx, key, spec), widgetAgentModels(ctx.supabase, ctx.deployment)])
    const out = await runAppAgent(ctx, event, apiKey, agentRequest(ctx, key, spec, memory, question, signal, true, picks[key]))
    if (out.failure) return { content: `Error from ${agentDisplayName(key, spec)}: ${out.failure.message}`, isError: true }
    return { content: out.text.trim() || '(no answer)', meta: { agent: key, rounds: out.rounds } }
  }
  return { def, run }
}

export async function runDeclaredAgent(
  ctx: WaInvocation,
  event: H3Event,
  apiKey: string,
  key: string,
  opts: { kickoff?: string } = {}
): Promise<DeclaredAgentResult> {
  const spec = ctx.manifest.agents?.[key]
  if (!spec) throw new WaRefusal(200, `app.json declares no agent named "${key}"`, 'badRequest')

  const ac = new AbortController()
  const timeout = setTimeout(() => ac.abort(), WA_AGENT_TIMEOUT_MS)
  const recorder = makeRunEventRecorder()
  const started = Date.now()
  try {
    const [memory, picks] = await Promise.all([readMemory(ctx, key, spec), widgetAgentModels(ctx.supabase, ctx.deployment)])
    const req = agentRequest(ctx, key, spec, memory, opts.kickoff?.trim() || DEFAULT_KICKOFF, ac.signal, false, picks[key])
    req.extraTools = (spec.consults ?? [])
      .filter((k) => ctx.manifest.agents?.[k])
      .map((k) => consultTool(ctx, event, apiKey, k, ac.signal))
    req.onEvent = recorder.onEvent
    const out = await runAppAgent(ctx, event, apiKey, req)

    if (out.memoryWritten && memory !== null) {
      await putAppRow(ctx.supabase, {
        deploymentId: ctx.deployment.id,
        collection: AGENT_MEMORY_COLLECTION,
        id: key,
        data: { text: capMemoryText(out.memoryText), updatedAt: Date.now() },
        createdBy: null,
        rowCap: deploymentLimits(ctx.deployment).rows
      }).catch((err) => console.warn('[widget-apps] agent memory write failed', ctx.deployment.id, key, err))
    }

    const finished = Date.now()
    await recordRun(ctx.supabase, {
      deployment_id: ctx.deployment.id,
      deployer_id: ctx.deployment.deployer_id,
      trigger: 'agent',
      name: key,
      status: out.failure ? (out.failure.code === 'timeout' ? 'timeout' : 'error') : 'ok',
      started_at: new Date(started).toISOString(),
      finished_at: new Date(finished).toISOString(),
      duration_ms: finished - started,
      wa_calls: 0,
      logs: [],
      error: out.failure?.message.slice(0, 500) ?? null,
      caller_id: ctx.payload.c,
      summary: out.text.slice(0, SUMMARY_MAX_CHARS) || null,
      events: recorder.settled() as Json,
      usage: out.usage,
      model: req.model
    })
    if (out.failure) throw out.failure
    return { agent: key, text: out.text, rounds: out.rounds, usage: out.usage, tradingOff: out.tradingOff }
  } finally {
    clearTimeout(timeout)
  }
}
