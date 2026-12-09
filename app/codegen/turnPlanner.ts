// The builder's FRONT DOOR: one small, fast model call at the start of a turn.
//
// The builder's own first round carries a ~36k-token system prompt plus the venue context
// and thinks before it writes, so the user could wait a long time for its first word — the
// contract even tells it to stay silent until the files are done. And agents only started
// after that round had decided to delegate. This call answers both: it says in a sentence
// what is about to happen, and on a NEW widget it may split the work so agents start at once.
//
// It is an OPTIMIZATION and never a dependency. Every failure — a timeout, an API error, a
// model that writes no plan, a plan that does not validate — leaves the turn exactly where
// it would have been, on the builder's own path. So it never throws, never retries (a retry
// would stall the very turn it exists to speed up), and only new widgets can fan out: on
// existing code the builder, which has read the code, decides that for itself.
//
// Pure of DOM and SDK (shared by the loop in the browser and on the server).

import { costCents, rateFor } from './credits'
import { BUILD_AGENT_MAX_FILES, BUILD_TASK_MAX_CHARS, normalizeOwnedFiles, ownedPath } from './agentBrief'
import { usageFromMessage, type TokenUsage } from './usage'
import { MANIFEST_PATH, type WidgetFile } from '~/widgets/files'
import { MODULE_MAX_LINES, MODULE_TARGET_LINES } from './granularity'

export const PLANNER_MODEL = 'anthropic/claude-haiku-5.5'
/** No first byte in this long: give up, the builder is already the answer. */
export const PLANNER_FIRST_BYTE_MS = 8_000
/** The most an acknowledgement alone may take (it runs alongside the builder). */
export const PLANNER_ACK_MS = 8_000
/** The most a plan may take. A new widget's builder waits on it, so it is bounded hard. */
export const PLANNER_PLAN_MS = 30_000
export const PLANNER_MAX_TOKENS = 3_000
/** Agents one plan may start: the full crew width (MAX_BUILD_AGENTS_PER_TURN, the most
 *  running AT ONCE). Re-delegating what a lane did not finish draws on the turn's lifetime
 *  count (MAX_BUILD_AGENTS_LIFETIME), which is twice this, once the team has reported. */
export const PLANNER_MAX_AGENTS = 8
const PLANNER_MIN_AGENTS = 2
/** Output set aside for a planned team on top of the one-request cap: enough for each agent
 *  to write its module. A turn that never fans out hands all of it back at settlement. */
export const TEAM_RESERVE_OUTPUT_TOKENS = PLANNER_MAX_AGENTS * 16_000
const ACK_MAX_CHARS = 400
const TITLE_MAX_CHARS = 80
const CONTRACT_MAX_CHARS = 12_000

export interface PlannedAgent {
  title: string
  files: string[]
  brief: string
}

export interface TurnPlan {
  title: string
  contract: string
  agents: PlannedAgent[]
}

/** A planned team's state while it runs, as a checkpoint carries it. `done` holds each
 *  finished lane's report by lane id. */
export interface TeamState {
  team: string
  plan: TurnPlan
  done: Record<string, string>
}

/** The plan tool for a team of at most `maxAgents` (Turbo raises it, see ~/codegen/teamMode). */
export function submitPlanTool(maxAgents: number = PLANNER_MAX_AGENTS) {
  return {
    name: 'submit_plan',
    description: 'Split this new widget into modules that separate agents will write at the same time.',
    input_schema: {
      type: 'object' as const,
      properties: {
        title: { type: 'string', description: 'What is being built, 2 to 6 words.' },
        contract: {
          type: 'string',
          description: 'Everything two agents must agree on: for each module its file, exported names, signatures, data shapes and events. Terse and code-like, under 300 words.'
        },
        agents: {
          type: 'array',
          description: `One entry per agent, 2 to ${maxAgents}.`,
          items: {
            type: 'object',
            properties: {
              title: { type: 'string', description: 'The module, 1 to 3 words: "Chart", "Order panel".' },
              files: { type: 'array', items: { type: 'string' }, description: 'The relative paths this agent alone owns.' },
              brief: { type: 'string', description: 'What this module does and the user\'s words that matter, under 120 words.' }
            },
            required: ['title', 'files', 'brief']
          }
        }
      },
      required: ['title', 'contract', 'agents']
    }
  }
}

export const SUBMIT_PLAN_TOOL = submitPlanTool(PLANNER_MAX_AGENTS)

const SHARED_RULES = `You are the front desk of Nexow's widget builder. A widget is a small app of JavaScript modules that runs in a sandboxed frame: index.js is its entry, other modules sit beside it (lib/chart.js, views/orders.js) and are imported by relative path with the extension. The builder and its agents know the platform's APIs in detail; you do not need to.

Write 1 or 2 short sentences to the user, in the language of their message, saying what is about to happen ("I'll build a BTC desk with a live chart and an order panel."). This appears at once, before any work has started. So never say anything is done, never state facts about data or results you have not seen, never ask a question, and use no headings or lists. A short follow-up with no detail ("yes", "go ahead") gets "On it." If the message only asks a question or asks for information rather than a change, write nothing at all.`

const planRules = (maxAgents: number) => `

This widget has no code yet. Decide whether to call submit_plan.

Call it only when the request needs several substantial modules that can be written independently: a multi-panel dashboard, a game, an app with several views, a frontend plus a backend. For anything small (one view, one chart, a calculator, a form) do not call it: one builder writes that faster than a team.

Planning rules:
- 2 to ${maxAgents} agents, fewer when you can. Each owns a coherent module and files no other agent owns.
- Plan SMALL files: every .js file stays under ${MODULE_MAX_LINES} lines (aim for ~${MODULE_TARGET_LINES}), one concern each. Give an agent with a large part a FOLDER it owns (a path ending in "/", e.g. "game/world/") so it can split its work across several small files, and name in the contract only the files other modules import.
- Exactly one agent owns index.js. It imports the other modules exactly as the contract states and mounts them, written against the contract while the others work.
- The contract is the only thing the agents share, so it must settle every cross-module question: each module's file, exported names, signatures, the shapes of the data passed between them, DOM containers, events.
- Add a backend only if the request needs the server: data shared across users or devices, something that runs while nobody has the widget open, or a public HTTP API. Then one agent owns app.json and backend/ (backend/index.js and any backend/ modules), and the contract states each route's name, input and output, and each collection's fields. The frontend calls routes with ctx.backend.call(name, input) and reads rows with ctx.db.query(collection, { where, sort, limit }), which returns { rows: [{ id, data }] }; the backend's ctx.db.find/get return flat rows ({ id, ...fields }), so the contract states which side reads which shape. Only the backend writes rows.
- Never assign README.md or docs/: the builder writes those afterwards.
- Plan exactly what was asked. Do not add features.
- A HUGE request (a whole professional platform: a trading workstation with every tool and indicator, a game with many systems) is built in stages over several turns. Plan only its FIRST STAGE: the core every later part hangs on, plus the two or three features the user named first, laid out so the rest slots in later as new modules. The builder offers the remaining parts as next steps. Your acknowledgement says what this first stage covers.`

export function plannerSystem(greenfield: boolean, maxAgents: number = PLANNER_MAX_AGENTS): string {
  return greenfield ? SHARED_RULES + planRules(maxAgents) : SHARED_RULES
}

function plannerUserMessage(userText: string, files: readonly WidgetFile[]): string {
  const live = files.filter((f) => f.code.trim())
  const tree = live.length
    ? `Files in this widget now: ${live.slice(0, 40).map((f) => f.path).join(', ')}`
    : 'This widget has no files yet.'
  return `${tree}\n\nThe user's message:\n${userText.slice(0, 8_000)}`
}

/** A widget with nothing written yet: the only case a plan may fan out on. */
export function isGreenfieldTree(files: readonly WidgetFile[]): boolean {
  return files.every((f) => !f.code.trim())
}

function clip(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

/**
 * submit_plan's input → a plan the team machinery can run, or null. The API does not
 * validate this input against a schema here, and a bad plan costs a whole team of model
 * calls, so anything doubtful is refused: the builder's own path is always available.
 */
export function validateTurnPlan(input: unknown, maxAgents: number = PLANNER_MAX_AGENTS): TurnPlan | null {
  if (!input || typeof input !== 'object') return null
  const raw = input as { title?: unknown; contract?: unknown; agents?: unknown }
  const title = clip(raw.title, TITLE_MAX_CHARS)
  const contract = clip(raw.contract, CONTRACT_MAX_CHARS)
  if (!title || !contract || !Array.isArray(raw.agents)) return null
  if (raw.agents.length < PLANNER_MIN_AGENTS || raw.agents.length > maxAgents) return null
  const agents: PlannedAgent[] = []
  const claimed: string[] = []
  let manifestOwners = 0
  for (const entry of raw.agents) {
    const a = (entry ?? {}) as { title?: unknown; files?: unknown; brief?: unknown }
    const agentTitle = clip(a.title, TITLE_MAX_CHARS)
    const brief = clip(a.brief, BUILD_TASK_MAX_CHARS)
    const files = normalizeOwnedFiles(a.files)
    if (!agentTitle || !brief || !files.length) return null
    // More paths than an agent may own would be cut silently: its module would be half-owned.
    if (Array.isArray(a.files) && a.files.length > BUILD_AGENT_MAX_FILES) return null
    for (const file of files) {
      const lower = file.toLowerCase()
      if (lower.endsWith('.md') || lower.startsWith('docs/')) return null
      if (claimed.some((c) => ownedPath([c], file) || ownedPath([file], c))) return null
      if (file === MANIFEST_PATH) manifestOwners++
      claimed.push(file)
    }
    agents.push({ title: agentTitle, files, brief })
  }
  if (manifestOwners > 1) return null
  // A backend split across a manifest with no code (or code with no manifest) cannot deploy.
  const hasBackendCode = claimed.some((c) => c.startsWith('backend/'))
  if (hasBackendCode !== (manifestOwners === 1)) return null
  return { title, contract, agents }
}

/** Planner tokens as the turn's own billing model would count them: one turn has one
 *  billing model, so the planner's cost rides as the equivalent output tokens and the gate
 *  and ledger need no second rate. Rounded up, so it is never under-charged. */
export function plannerBillingUsage(usage: TokenUsage, billingModel: string): TokenUsage {
  const perToken = rateFor(billingModel).output
  const outputTokens = perToken > 0 ? Math.ceil(costCents(usage, PLANNER_MODEL) / perToken) : 0
  return { inputTokens: 0, outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0 }
}

/** What the builder reads once a planned team has finished, or was cut off. Plain user text
 *  rather than a synthesized tool call: nothing in the conversation claims the model made a
 *  call it never made. Byte-stable once written, since it lands in the checkpoint's tail. */
/** The first words of the team's handoff: a resumed turn reads them as the design already settled. */
export const TEAM_HANDOFF_HEAD = '[Build system, not the user] A planning step split this new widget into agents'

export function teamHandoff(state: TeamState): string {
  const reports = state.plan.agents.map((agent, i) => {
    const lane = `${state.team}~${i + 1}`
    const report = state.done[lane]
    const head = `## ${agent.title} (${agent.files.join(', ')})`
    return report ? `${head}\n${report}` : `${head}\nThis agent did not finish. Its files may be missing or partial: check them with read_file, then finish them yourself or re-delegate them with run_agents.`
  })
  return [
    `${TEAM_HANDOFF_HEAD}, which have already run in parallel. Do not rewrite their finished modules.`,
    '',
    `PLAN: ${state.plan.title}`,
    '',
    'SHARED CONTRACT:',
    state.plan.contract,
    '',
    'AGENT REPORTS:',
    reports.join('\n\n'),
    '',
    'Now finish the build: list_files, check that every import resolves and every module is mounted, fix seams with edit_file, finish anything a report lists as not written, write README.md, then tell the user, in two to four short sentences in the language of their message, what now works and what comes next. A short acknowledgement is already on screen; do not repeat it.'
  ].join('\n')
}

interface PlannerStream {
  on(event: 'text', cb: (delta: string) => void): unknown
  on(event: 'streamEvent', cb: (event: unknown) => void): unknown
  finalMessage(): Promise<{ content?: unknown; usage?: unknown; stop_reason?: string | null }>
}

interface PlannerClient {
  messages: {
    stream(args: Record<string, unknown>, options?: { signal?: AbortSignal; maxRetries?: number }): PlannerStream
  }
}

export interface RunTurnPlannerOptions {
  client: PlannerClient
  userText: string
  files: readonly WidgetFile[]
  greenfield: boolean
  /** The turn's billing model (see plannerBillingUsage). */
  billingModel: string
  /** The most agents a plan may start (default PLANNER_MAX_AGENTS; a Turbo turn's width). */
  maxAgents?: number
  signal?: AbortSignal
  onAck?: (delta: string) => void
  onUsage?: (usage: TokenUsage) => void
}

/** Stream the acknowledgement; resolve to a valid plan, or null. Never rejects. */
export async function runTurnPlanner(o: RunTurnPlannerOptions): Promise<TurnPlan | null> {
  if (!o.userText.trim()) return null
  const maxAgents = Math.max(PLANNER_MIN_AGENTS, o.maxAgents ?? PLANNER_MAX_AGENTS)
  const ac = new AbortController()
  const onParentAbort = () => ac.abort()
  o.signal?.addEventListener('abort', onParentAbort)
  const overall = setTimeout(() => ac.abort(), o.greenfield ? PLANNER_PLAN_MS : PLANNER_ACK_MS)
  let firstByte: ReturnType<typeof setTimeout> | null = setTimeout(() => ac.abort(), PLANNER_FIRST_BYTE_MS)
  const sawByte = () => {
    if (firstByte) clearTimeout(firstByte)
    firstByte = null
  }
  let acked = 0
  try {
    const stream = o.client.messages.stream(
      {
        model: PLANNER_MODEL,
        max_tokens: PLANNER_MAX_TOKENS,
        // It has one easy job, and thinking first would delay the very word it exists to send.
        thinking: { type: 'disabled' },
        system: plannerSystem(o.greenfield, maxAgents),
        messages: [{ role: 'user', content: plannerUserMessage(o.userText, o.files) }],
        ...(o.greenfield ? { tools: [submitPlanTool(maxAgents)], tool_choice: { type: 'auto' } } : {})
      },
      { signal: ac.signal, maxRetries: 0 }
    )
    stream.on('streamEvent', sawByte)
    stream.on('text', (delta) => {
      if (acked >= ACK_MAX_CHARS) return
      const piece = delta.slice(0, ACK_MAX_CHARS - acked)
      acked += piece.length
      if (piece) o.onAck?.(piece)
    })
    const message = await stream.finalMessage()
    const usage = usageFromMessage(message)
    if (usage) o.onUsage?.(plannerBillingUsage(usage, o.billingModel))
    if (!o.greenfield || message.stop_reason === 'max_tokens' || message.stop_reason === 'refusal') return null
    const blocks = Array.isArray(message.content) ? (message.content as { type?: string; name?: string; input?: unknown }[]) : []
    const call = blocks.find((b) => b.type === 'tool_use' && b.name === SUBMIT_PLAN_TOOL.name)
    return call ? validateTurnPlan(call.input, maxAgents) : null
  } catch {
    // Whatever went wrong, the builder runs as it always did. What was already shown stands.
    return null
  } finally {
    sawByte()
    clearTimeout(overall)
    o.signal?.removeEventListener('abort', onParentAbort)
  }
}
