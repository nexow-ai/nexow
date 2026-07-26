// Turning a built Agent into an actual run. The builder (contract.ts) is the
// staging ground — a name, an accent, a harness of enabled/disabled pieces, and
// free-form instructions. To make an agent *workable* right now (before the
// deferred Cloudflare Worker runtime lands) we run it locally: the browser talks
// straight to Anthropic with the user's own key (private/BYOK mode, the same
// transport codegen uses in useAnthropicStream).
//
// This module is the pure, DOM-free leaf of that run path: it turns an Agent's
// spec into the two things a chat completion needs — a composed system prompt and
// a concrete model id — plus the chat message shape. Kept side-effect-free and
// unit-tested (no crypto/Date/network); the composable useAgentRun drives the
// actual streaming call with these.

import { AGENT_MODELS, HARNESSES, type Agent, type AgentModel, type HarnessConfig } from './contract'
import type { AgentToolsConfig } from './deployContract'

/** Reply token cap for a single agent turn. Generous for a chat answer, far below
 *  the 64k codegen cap since agents converse rather than emit whole widgets. */
export const AGENT_RUN_MAX_TOKENS = 4096

/** Model used when the Model harness isn't wired — a capable, cost-sensible middle
 *  (mirrors codegen's "don't default new users to Opus rates" philosophy). */
export const DEFAULT_AGENT_RUN_MODEL: AgentModel = 'claude-sonnet-5'

export type AgentChatRole = 'user' | 'assistant'

/** One step of an assistant turn's timeline (the loop-driven run paints these). */
export type AgentRunEvent =
  | { id: string, type: 'text', text: string }
  | {
    id: string
    type: 'tool'
    name: string
    status: 'running' | 'done' | 'error'
    input?: Record<string, unknown>
    /** Model-facing result text, capped for display. */
    result?: string
  }
  | {
    id: string
    type: 'search'
    status: 'running' | 'done' | 'error'
    query?: string
    results: { title: string, url: string }[]
  }

export interface AgentChatMessage {
  /** Stable id (caller supplies crypto.randomUUID()). */
  id: string
  role: AgentChatRole
  content: string
  /** Set on the assistant message when the run failed (renders as an error note). */
  error?: boolean
  /** Ordered step timeline of a loop-driven assistant turn (tools, searches, text). */
  events?: AgentRunEvent[]
}

/** Read a string field off a harness config, trimmed; '' when absent/blank. */
function str(cfg: HarnessConfig | undefined, key: string): string {
  const v = cfg?.[key]
  return typeof v === 'string' ? v.trim() : ''
}

/** Read a string[] field off a harness config, dropping blanks; [] when absent. */
function list(cfg: HarnessConfig | undefined, key: string): string[] {
  const v = cfg?.[key]
  return Array.isArray(v) ? v.map((s) => String(s).trim()).filter(Boolean) : []
}

/** True only when the harness exists AND is switched on. */
function on(agent: Agent, key: (typeof HARNESSES)[number]['key']): boolean {
  return !!agent.spec.harness[key]?.enabled
}

/**
 * The concrete Anthropic model id to run this agent with: the Model harness's
 * pick when it's enabled and valid, else DEFAULT_AGENT_RUN_MODEL. Guards a
 * persisted/stale value so we never send the API an unknown model.
 */
export function resolveRunModel(agent: Agent): string {
  if (on(agent, 'model')) {
    const picked = str(agent.spec.harness.model, 'model')
    if ((AGENT_MODELS as readonly string[]).includes(picked)) return picked
  }
  return DEFAULT_AGENT_RUN_MODEL
}

/**
 * Compose the system prompt from the agent's identity + its *enabled* harness
 * pieces. Disabled harnesses contribute nothing (wiring one on visibly changes
 * how the agent behaves — the whole point of the radial). Tools are described,
 * not executed: client-side we can't run them yet, so the agent is told to reason
 * about them rather than call them.
 */
export function composeSystemPrompt(agent: Agent): string {
  const name = agent.name.trim() || 'the agent'
  const sections: string[] = [
    `You are "${name}", an autonomous AI agent built in Nexow. Stay in character as this agent and be concise, direct and helpful.`
  ]

  const instructions = agent.spec.instructions?.trim()
  if (instructions) sections.push(`# Instructions\n${instructions}`)

  if (on(agent, 'memory')) {
    const note = str(agent.spec.harness.memory, 'note')
    sections.push(
      `# Memory\nYou carry long-term memory across runs${note ? ` under the namespace "${note}"` : ''}. Draw on prior context where relevant.`
    )
  }

  if (on(agent, 'skills')) {
    const items = list(agent.spec.harness.skills, 'items')
    sections.push(
      items.length
        ? `# Skills\nYou can apply these skills: ${items.join(', ')}.`
        : `# Skills\nYou can apply reusable skills when they fit the task.`
    )
  }

  if (on(agent, 'tools')) {
    const items = list(agent.spec.harness.tools, 'items')
    sections.push(
      `# Tools\n${
        items.length ? `You have access to these tools: ${items.join(', ')}. ` : ''
      }Tool execution isn't wired in this preview — when a tool would be needed, explain what you would do with it instead of calling it.`
    )
  }

  if (on(agent, 'knowledge')) {
    const note = str(agent.spec.harness.knowledge, 'note')
    sections.push(
      `# Knowledge\nYou can draw on reference sources${note ? `: ${note}` : ''}.`
    )
  }

  return sections.join('\n\n')
}

// ───────────────────────── the real (tool-wired) prompt ─────────────────────────

export interface AgentPromptOptions {
  /** Interactive Test-tab run (a user is present) vs deployed scheduled run. */
  interactive: boolean
  /** Current persistent memory text ('' when empty/disabled). */
  memoryText: string
  /** The normalized Tools harness config (grants drive the tool descriptions). */
  cfg: AgentToolsConfig
}

/** Human-readable line per granted tool family, per mode. */
function grantLines(cfg: AgentToolsConfig, interactive: boolean): string[] {
  const g = cfg.grants
  const lines: string[] = []
  if (g.web) lines.push('- web_search: search the live web for current information.')
  if (g.market) lines.push('- market_history: historical OHLC candles from market venues.')
  if (g.db && (interactive || cfg.dbConnectionId)) lines.push('- query_database: read-only SQL against the connected database.')
  if (g.account && (interactive || cfg.brokerConnectionId)) lines.push('- account_snapshot: read-only broker balance and open positions.')
  if (interactive && g.social) lines.push('- social_feed: read/search connected social feeds.')
  if (interactive && g.vector) lines.push('- vector_search: search the connected vector database.')
  if (interactive && g.widgets) lines.push('- widget/screen tools: list, read, create, refine, arrange and link dashboard widgets.')
  if (g.signals) lines.push('- emit_signal: report findings to the user\'s alert inbox ("notify") or to dashboard widgets on your channel ("bus").')
  if (g.trading) {
    if (interactive) {
      lines.push('- place_order / close_position: trade on the connected broker — every order opens a confirmation dialog and only executes if the user approves.')
    } else if (cfg.unattendedTrading && cfg.brokerConnectionId) {
      lines.push(`- place_order / close_position: you may trade unattended on the connected broker, capped at ${cfg.maxOrdersPerRun} order(s) per run. Trade only when your instructions clearly call for it.`)
    }
  }
  return lines
}

/**
 * Compose the system prompt for a REAL run — tools execute, memory persists,
 * signals deliver. Replaces composeSystemPrompt's "isn't wired" preview text
 * wherever the loop-driven runtime is used (Test tab and deployed runs); the
 * legacy composer stays for the pre-tools fallback path.
 */
export function composeAgentSystemPrompt(agent: Agent, opts: AgentPromptOptions): string {
  const name = agent.name.trim() || 'the agent'
  const sections: string[] = [
    `You are "${name}", an autonomous AI agent built in Nexow. Stay in character as this agent and be concise, direct and helpful.`
  ]

  if (!opts.interactive) {
    sections.push(
      '# Scheduled run\nYou are running unattended on a schedule — no user is present to answer questions. Work the errand your instructions describe using your tools, then finish with a concise report of what you found and did. If something worth the user\'s attention happened, emit a "notify" signal.'
    )
  }

  const instructions = agent.spec.instructions?.trim()
  if (instructions) sections.push(`# Instructions\n${instructions}`)

  if (on(agent, 'memory')) {
    const namespace = str(agent.spec.harness.memory, 'note')
    const head = `# Memory\nYou have persistent memory carried across runs${namespace ? ` (namespace "${namespace}")` : ''}. Use memory_write to store concise, durable notes your future runs will need; use memory_read to re-check it mid-run.`
    sections.push(opts.memoryText ? `${head}\n\nYour memory currently holds:\n${opts.memoryText}` : `${head} It is currently empty.`)
  }

  if (on(agent, 'skills')) {
    const items = list(agent.spec.harness.skills, 'items')
    sections.push(
      items.length
        ? `# Skills\nYou can apply these skills: ${items.join(', ')}.`
        : `# Skills\nYou can apply reusable skills when they fit the task.`
    )
  }

  const lines = grantLines(opts.cfg, opts.interactive)
  if (lines.length) {
    sections.push(`# Tools\nYou have these tools — use them rather than guessing:\n${lines.join('\n')}`)
  }

  if (on(agent, 'knowledge')) {
    const note = str(agent.spec.harness.knowledge, 'note')
    sections.push(`# Knowledge\nYou can draw on reference sources${note ? `: ${note}` : ''}.`)
  }

  if (opts.cfg.grants.signals) {
    sections.push(`# Signals\nWidgets subscribe to your channel "agent:${agent.id}". Bus signals reach them live; notify signals land in the user's alert inbox.`)
  }

  return sections.join('\n\n')
}
