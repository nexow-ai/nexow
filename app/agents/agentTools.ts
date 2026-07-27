// The Agent tool surface: which tool definitions an agent's grants expose, plus a
// dependency-injected executor that layers the agent-specific tools (persistent
// memory, signals) over a delegate that runs everything else.
//
// The same module serves both run modes:
//   - interactive (Test tab): the delegate is makeCopilotExecutor(...) so data,
//     widget and trading tools hit the app's real capabilities — including the
//     structural order-confirm dialog.
//   - deployed (agents:tick sweep): the delegate is the server-side data executor
//     (server/utils/agentRunner.ts); browser-only tools are structurally absent
//     from the defs, so the model can never call them.
//
// Grant enforcement is belt-and-braces: defs are composed FROM the grants (a tool
// that isn't granted isn't visible), and the executor re-checks the grant before
// delegating (a def-composition bug must not become a capability leak).

import type { ServerToolSpec, ToolDef, ToolExecutor, ToolResult } from '~/copilot/copilotAgentLoop'
import {
  COPILOT_SERVER_TOOLS,
  copilotClientTools,
  copilotToolKind,
  copilotToolTitle
} from '~/copilot/copilotTools'
import { AGENT_MEMORY_MAX_CHARS, type AgentToolsConfig, type ToolGrantKey } from './deployContract'

// ───────────────────────────── agent-specific defs ───────────────────────

/** Cap on an emit_signal payload's JSON — signals are pointers, not payloads. */
export const AGENT_SIGNAL_MAX_PAYLOAD_CHARS = 2000

const MEMORY_TOOLS: ToolDef[] = [
  {
    name: 'memory_read',
    description: 'Read your persistent memory — durable notes you carry across runs. Call it early when past context could matter.',
    input_schema: { type: 'object', properties: {} }
  },
  {
    name: 'memory_write',
    description: `Write to your persistent memory (kept across runs, max ${AGENT_MEMORY_MAX_CHARS} characters — keep it curated). Use mode "append" to add a note, "replace" to rewrite the whole memory.`,
    input_schema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['append', 'replace'], description: 'append adds to the end; replace rewrites everything (default "append").' },
        text: { type: 'string', description: 'The note to store — concise, factual, future-useful.' }
      },
      required: ['text']
    }
  }
]

const SIGNAL_TOOL: ToolDef = {
  name: 'emit_signal',
  description: 'Send a signal from this agent. delivery "notify" lands in the user\'s alert inbox (use for findings worth interrupting for); "bus" broadcasts to dashboard widgets listening on this agent\'s channel (use for data updates widgets react to).',
  input_schema: {
    type: 'object',
    properties: {
      topic: { type: 'string', description: 'Short kebab-case topic, e.g. "price-alert", "daily-digest".' },
      payload: { type: 'object', description: 'Small JSON payload (a headline, a value, a symbol — not a report).' },
      delivery: { type: 'string', enum: ['notify', 'bus'], description: 'Where the signal goes (default "notify").' }
    },
    required: ['topic']
  }
}

// ───────────────────────────── def composition ───────────────────────────

export interface AgentToolContext {
  /** Interactive Test-tab run (browser) vs deployed scheduled run (server). */
  interactive: boolean
  /** Memory harness enabled → memory_read/memory_write are offered. */
  memory: boolean
}

/** Anthropic server tools for this agent (web_search when granted). */
export function agentServerTools(cfg: AgentToolsConfig): ServerToolSpec[] {
  return cfg.grants.web ? COPILOT_SERVER_TOOLS : []
}

/** The connector-ish copilot tool names, per grant, per mode. Deployed db/account
 *  tools additionally require a cloud connection id — a def the executor could
 *  never serve must not be visible to the model. */
function allowedCopilotNames(cfg: AgentToolsConfig, ctx: AgentToolContext): Set<string> {
  const g = cfg.grants
  const names = new Set<string>()
  if (g.market) names.add('market_history')
  if (ctx.interactive) {
    if (g.db) names.add('query_database')
    if (g.account) names.add('account_snapshot')
    if (g.social) names.add('social_feed')
    if (g.vector) names.add('vector_search')
    if (g.db || g.market || g.account || g.social || g.vector) names.add('list_connections')
    if (g.widgets) {
      for (const n of ['list_widgets', 'read_widget', 'create_widget', 'arrange_widgets', 'refine_widget', 'link_widgets', 'list_links', 'list_screens', 'create_screen', 'switch_screen']) names.add(n)
    }
    if (g.trading) {
      names.add('place_order')
      names.add('close_position')
    }
  } else {
    if (g.db && cfg.dbConnectionId) names.add('query_database')
    if (g.account && cfg.brokerConnectionId) names.add('account_snapshot')
    if (g.trading && cfg.unattendedTrading && cfg.brokerConnectionId) {
      names.add('place_order')
      names.add('close_position')
    }
  }
  return names
}

/** The client tool defs this agent's grants expose in the given mode. Copilot defs
 *  are reused verbatim (one canonical schema per tool name) and filtered by grant;
 *  the agent-specific memory/signal tools are appended. */
export function agentClientTools(cfg: AgentToolsConfig, ctx: AgentToolContext): ToolDef[] {
  const allowed = allowedCopilotNames(cfg, ctx)
  const base = copilotClientTools({
    connectors: true,
    widgets: ctx.interactive && cfg.grants.widgets,
    trading: allowed.has('place_order')
  }).filter((def) => allowed.has(def.name))
  const tools = [...base]
  if (ctx.memory) tools.push(...MEMORY_TOOLS)
  if (cfg.grants.signals) tools.push(SIGNAL_TOOL)
  return tools
}

// ───────────────────────────── the executor ──────────────────────────────

/** What the agent executor needs, injected (no composable/server imports here). */
export interface AgentToolDeps {
  /** Runs every non-agent-specific tool: makeCopilotExecutor(deps) in the browser,
   *  the server data executor in deployed runs. Null → those tools error politely. */
  delegate: ToolExecutor | null
  /** Current persistent memory text ('' when empty). */
  readMemory: () => Promise<string>
  /** Apply a memory write; returns the stored text after capping. */
  writeMemory: (mode: 'append' | 'replace', text: string) => Promise<string>
  /** Deliver a signal (cloud insert in cloud mode, local bus/inbox in privacy mode). */
  emitSignal: (topic: string, payload: Record<string, unknown>, delivery: 'notify' | 'bus') => Promise<void>
}

/** Which grant a delegated tool name requires (executor-side re-check). */
const GRANT_BY_TOOL: Record<string, ToolGrantKey> = {
  query_database: 'db',
  market_history: 'market',
  social_feed: 'social',
  vector_search: 'vector',
  account_snapshot: 'account',
  place_order: 'trading',
  close_position: 'trading',
  list_widgets: 'widgets',
  read_widget: 'widgets',
  create_widget: 'widgets',
  arrange_widgets: 'widgets',
  refine_widget: 'widgets',
  link_widgets: 'widgets',
  list_links: 'widgets',
  list_screens: 'widgets',
  create_screen: 'widgets',
  switch_screen: 'widgets'
}

/** Build the executor the loop calls. Memory and signal tools are handled here;
 *  everything else is grant-checked and delegated. */
export function makeAgentExecutor(cfg: AgentToolsConfig, deps: AgentToolDeps): ToolExecutor {
  return async function executeTool(name, input, toolUseId): Promise<ToolResult> {
    try {
      switch (name) {
        case 'memory_read': {
          const text = await deps.readMemory()
          return {
            content: text
              ? `Your memory (${text.length}/${AGENT_MEMORY_MAX_CHARS} chars):\n${text}`
              : 'Your memory is empty.',
            meta: { chars: text.length }
          }
        }

        case 'memory_write': {
          const text = String(input.text ?? '').trim()
          if (!text) throw new Error('memory_write requires text')
          const mode = input.mode === 'replace' ? 'replace' : 'append'
          const stored = await deps.writeMemory(mode, text)
          return {
            content: `Memory ${mode === 'replace' ? 'replaced' : 'updated'} (${stored.length}/${AGENT_MEMORY_MAX_CHARS} chars).`,
            meta: { mode, chars: stored.length }
          }
        }

        case 'emit_signal': {
          const topic = String(input.topic ?? '').trim()
          if (!topic) throw new Error('emit_signal requires a topic')
          const delivery = input.delivery === 'bus' ? 'bus' : 'notify'
          let payload = (input.payload && typeof input.payload === 'object' && !Array.isArray(input.payload))
            ? (input.payload as Record<string, unknown>)
            : {}
          try {
            if (JSON.stringify(payload).length > AGENT_SIGNAL_MAX_PAYLOAD_CHARS) {
              payload = { note: 'payload truncated — keep signal payloads small' }
            }
          } catch {
            payload = {}
          }
          await deps.emitSignal(topic, payload, delivery)
          return {
            content: delivery === 'bus'
              ? `Signal "${topic}" broadcast to widgets on this agent's channel.`
              : `Signal "${topic}" delivered to the user's alert inbox.`,
            meta: { topic, delivery, payload }
          }
        }

        default: {
          const grant = GRANT_BY_TOOL[name]
          if (grant && !cfg.grants[grant]) {
            return { content: `The "${name}" tool is not enabled for this agent.`, isError: true }
          }
          if (!deps.delegate) {
            return { content: `The "${name}" tool is not available in this run.`, isError: true }
          }
          return await deps.delegate(name, input, toolUseId)
        }
      }
    } catch (e) {
      return { content: `Error: ${e instanceof Error ? e.message : String(e)}`, isError: true }
    }
  }
}

// ───────────────────────────── timeline labels ───────────────────────────

/** Short mono "command" title for a timeline step (extends the copilot map). */
export function agentToolTitle(name: string): string {
  switch (name) {
    case 'memory_read': return 'memory.read'
    case 'memory_write': return 'memory.write'
    case 'emit_signal': return 'signal.emit'
    default: return copilotToolTitle(name)
  }
}

/** Tool name → UI kind (icon/category) for the timeline. */
export function agentToolKind(name: string): string {
  switch (name) {
    case 'memory_read':
    case 'memory_write': return 'memory'
    case 'emit_signal': return 'signal'
    default: return copilotToolKind(name)
  }
}
