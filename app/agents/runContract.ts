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

/** Reply token cap for a single agent turn. Generous for a chat answer, far below
 *  the 64k codegen cap since agents converse rather than emit whole widgets. */
export const AGENT_RUN_MAX_TOKENS = 4096

/** Model used when the Model harness isn't wired — a capable, cost-sensible middle
 *  (mirrors codegen's "don't default new users to Opus rates" philosophy). */
export const DEFAULT_AGENT_RUN_MODEL: AgentModel = 'claude-sonnet-5'

export type AgentChatRole = 'user' | 'assistant'

export interface AgentChatMessage {
  /** Stable id (caller supplies crypto.randomUUID()). */
  id: string
  role: AgentChatRole
  content: string
  /** Set on the assistant message when the run failed (renders as an error note). */
  error?: boolean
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
