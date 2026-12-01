// The deploy half of the Agents contract: the structured tool grants stored in the
// Tools harness, and the validated snapshot (`AgentDeploySpec`) that a Deploy ships
// to the server. The snapshot — not the live builder doc — is what scheduled runs
// execute, so deployed behavior only changes on an explicit re-deploy.
//
// Like contract.ts this is a pure, DOM-free, dependency-free leaf (its one import is
// the bots schedule grammar, itself a pure leaf). It is shared by the harness drawer
// (grant switches), useAgentRun (interactive tool surface), the deploy routes and the
// agents:tick sweep — and on the server every stored snapshot is STILL untrusted
// input, so validateAgentDeploySpec follows the validateSpec idiom: total, returns
// {ok|error}, never throws.

import { scheduleToMs } from '~/bots/contract'
import { normalizeModelId } from '~/ai/models'
import { MAX_ORDERS_PER_RUN } from '~/widgets/apps/manifest'
import {
  AGENT_TRIGGERS,
  isAgentModel,
  type Agent,
  type AgentTrigger,
  type HarnessConfig
} from './contract'
import { DEFAULT_AGENT_RUN_MODEL, resolveRunModel } from './runContract'

// ───────────────────────────── caps & quotas ─────────────────────────────

/** Assistant-turn cap per run (interactive and deployed) — an agent errand, not a
 *  Copilot session (12) or a widget build (6 with bigger turns). */
export const AGENT_DEPLOY_MAX_ROUNDS = 8

/** Hard cap on the persistent memory doc (chars of `text`). */
export const AGENT_MEMORY_MAX_CHARS = 8000

/** Ceiling on unattended orders per scheduled run (the spec value is clamped 1..this). */
export const AGENT_MAX_ORDERS_PER_RUN = MAX_ORDERS_PER_RUN

/** Deployed-agent count per plan (deploy route enforces; client mirrors for the gate).
 *  Mirrors the counts advertised in app/components/account/plans.ts. */
export const AGENT_QUOTAS: Record<string, number> = {
  free: 3,
  supporter: 10,
  sponsor: 100,
  partner: 100
}

/** Quota for an unknown/absent plan key (no credit account yet = free tier). */
export const DEFAULT_AGENT_QUOTA = AGENT_QUOTAS.free!

/** Cadence → sweep interval. 'manual' has no schedule (run-now only). */
export function cadenceToMs(cadence: AgentTrigger): number | null {
  return cadence === 'manual' ? null : scheduleToMs(cadence)
}

/** Trim memory to the cap keeping the TAIL — the newest notes are the valuable
 *  ones. Shared by the browser store (useAgentMemory) and the server runner. */
export function capMemoryText(text: string): string {
  return text.length > AGENT_MEMORY_MAX_CHARS ? text.slice(text.length - AGENT_MEMORY_MAX_CHARS) : text
}

// ───────────────────────────── tool grants ───────────────────────────────

/** One switch per tool family the harness drawer offers. Server-safe families run
 *  in deployed runs too; widgets/vector/social are interactive-only in v1 (no
 *  cloud-credential or DOM path exists server-side). */
export interface ToolGrants {
  /** Anthropic web_search server tool. */
  web: boolean
  /** market_history over keyless + connected venues. */
  market: boolean
  /** account_snapshot (read-only broker state). */
  account: boolean
  /** query_database (read-only SQL). */
  db: boolean
  /** vector_search (interactive only). */
  vector: boolean
  /** social_feed (interactive only). */
  social: boolean
  /** Dashboard widget/screen/link tools (interactive only). */
  widgets: boolean
  /** emit_signal → widget bus / alert inbox. */
  signals: boolean
  /** place_order / close_position. Interactive runs always confirm via dialog. */
  trading: boolean
}

export type ToolGrantKey = keyof ToolGrants

/** Grant keys in the drawer's display order. */
export const TOOL_GRANT_KEYS: ToolGrantKey[] = [
  'web', 'market', 'account', 'db', 'vector', 'social', 'widgets', 'signals', 'trading'
]

/** Families that also run server-side in deployed runs. */
export const SERVER_SAFE_GRANTS: ToolGrantKey[] = ['web', 'market', 'account', 'db', 'signals', 'trading']

/** The Tools harness config in its structured form. */
export interface AgentToolsConfig {
  grants: ToolGrants
  /** Explicit opt-in: deployed runs may place orders with no human in the loop.
   *  Interactive runs ignore this — they always go through the confirm dialog. */
  unattendedTrading: boolean
  /** Orders allowed per deployed run (clamped 1..AGENT_MAX_ORDERS_PER_RUN). */
  maxOrdersPerRun: number
  /** Cloud connection ids (bot_connections rows) for deployed db/account/trading. */
  dbConnectionId?: string
  brokerConnectionId?: string
}

/** Grants for a fresh Tools harness — useful data tools on, anything that spends
 *  money or mutates state off. Also the mapping for legacy free-text records. */
export function defaultToolGrants(): ToolGrants {
  return {
    web: true,
    market: true,
    account: false,
    db: false,
    vector: false,
    social: false,
    widgets: false,
    signals: true,
    trading: false
  }
}

function bool(v: unknown, fallback: boolean): boolean {
  return typeof v === 'boolean' ? v : fallback
}

/** Clamp a maxOrdersPerRun-ish value into 1..AGENT_MAX_ORDERS_PER_RUN. */
export function clampMaxOrders(v: unknown): number {
  const n = Math.floor(Number(v))
  if (!Number.isFinite(n)) return 1
  return Math.min(AGENT_MAX_ORDERS_PER_RUN, Math.max(1, n))
}

/**
 * Read the Tools harness config into its structured form. TOTAL: any legacy shape
 * (the old free-text `{ items: string[] }`, junk, or nothing at all) maps to the
 * conservative defaults instead of crashing the drawer or the runner. Unknown keys
 * on the config (including the legacy `items`) are left untouched by callers that
 * write back — HarnessConfig is free-form by design.
 */
export function normalizeToolGrants(cfg: HarnessConfig | undefined): AgentToolsConfig {
  const defaults = defaultToolGrants()
  const rawGrants = cfg && typeof cfg.grants === 'object' && cfg.grants !== null
    ? (cfg.grants as Record<string, unknown>)
    : undefined
  const grants = {} as ToolGrants
  for (const key of TOOL_GRANT_KEYS) grants[key] = bool(rawGrants?.[key], defaults[key])
  return {
    grants,
    unattendedTrading: bool(cfg?.unattendedTrading, false) && grants.trading,
    maxOrdersPerRun: clampMaxOrders(cfg?.maxOrdersPerRun ?? 1),
    dbConnectionId: typeof cfg?.dbConnectionId === 'string' && cfg.dbConnectionId ? cfg.dbConnectionId : undefined,
    brokerConnectionId: typeof cfg?.brokerConnectionId === 'string' && cfg.brokerConnectionId ? cfg.brokerConnectionId : undefined
  }
}

// ───────────────────────────── deploy snapshot ───────────────────────────

/** The validated snapshot a deployment executes. Everything the server runner
 *  needs, nothing it should have to re-derive from the live builder doc. */
export interface AgentDeploySpec {
  agentId: string
  name: string
  instructions: string
  model: string
  cadence: AgentTrigger
  tools: AgentToolsConfig
  /** Memory harness enabled → the runner reads/writes the agent-memory doc. */
  memoryEnabled: boolean
  skills: string[]
  knowledge: string
}

const MAX_NAME_CHARS = 120
const MAX_INSTRUCTIONS_CHARS = 8000
const MAX_SKILLS = 20
const MAX_SKILL_CHARS = 80
const MAX_KNOWLEDGE_CHARS = 2000

/** Loose UUID shape (any version) — agent ids come from crypto.randomUUID(). */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function cap(s: string, max: number): string {
  return s.length > max ? s.slice(0, max) : s
}

/**
 * Validate untrusted input into an AgentDeploySpec. Runs at the deploy route AND
 * before every sweep execution (a stored row is still untrusted input to an
 * executor). Never throws; unknown fields are dropped, sizes are capped, and the
 * tools config goes through normalizeToolGrants so it is total by construction.
 */
export function validateAgentDeploySpec(
  input: unknown
): { ok: true, spec: AgentDeploySpec } | { ok: false, error: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: 'spec must be an object' }
  }
  const raw = input as Record<string, unknown>

  const agentId = typeof raw.agentId === 'string' ? raw.agentId.trim() : ''
  if (!UUID_RE.test(agentId)) return { ok: false, error: 'agentId must be a UUID' }

  const name = typeof raw.name === 'string' ? cap(raw.name.trim(), MAX_NAME_CHARS) : ''
  if (!name) return { ok: false, error: 'name is required' }

  const model = typeof raw.model === 'string' && isAgentModel(raw.model)
    ? normalizeModelId(raw.model)
    : DEFAULT_AGENT_RUN_MODEL

  const cadence = typeof raw.cadence === 'string' && (AGENT_TRIGGERS as readonly string[]).includes(raw.cadence)
    ? (raw.cadence as AgentTrigger)
    : null
  if (!cadence) return { ok: false, error: `cadence must be one of: ${AGENT_TRIGGERS.join(', ')}` }

  // normalizeToolGrants is total, so any junk in `tools` degrades to defaults
  // rather than failing the deploy — but unattended trading must have been an
  // explicit boolean opt-in, never inferred from a malformed payload.
  const tools = normalizeToolGrants(raw.tools as HarnessConfig | undefined)
  if (tools.unattendedTrading && (raw.tools as Record<string, unknown> | undefined)?.unattendedTrading !== true) {
    tools.unattendedTrading = false
  }
  if (tools.unattendedTrading && !tools.brokerConnectionId) {
    return { ok: false, error: 'unattended trading requires a cloud broker connection' }
  }

  const skills = Array.isArray(raw.skills)
    ? raw.skills.map((s) => cap(String(s).trim(), MAX_SKILL_CHARS)).filter(Boolean).slice(0, MAX_SKILLS)
    : []

  return {
    ok: true,
    spec: {
      agentId,
      name,
      instructions: typeof raw.instructions === 'string' ? cap(raw.instructions.trim(), MAX_INSTRUCTIONS_CHARS) : '',
      model,
      cadence,
      tools,
      memoryEnabled: raw.memoryEnabled === true,
      skills,
      knowledge: typeof raw.knowledge === 'string' ? cap(raw.knowledge.trim(), MAX_KNOWLEDGE_CHARS) : ''
    }
  }
}

/** Build the deploy snapshot from the live builder doc. Pure: reads the agent's
 *  enabled harnesses the same way composeSystemPrompt does. */
export function buildDeploySpec(agent: Agent): AgentDeploySpec {
  const h = agent.spec.harness
  const on = (key: keyof typeof h) => !!h[key]?.enabled
  const strField = (cfg: HarnessConfig | undefined, key: string): string => {
    const v = cfg?.[key]
    return typeof v === 'string' ? v.trim() : ''
  }
  const skills = on('skills') && Array.isArray(h.skills?.items)
    ? (h.skills!.items as unknown[]).map((s) => String(s).trim()).filter(Boolean)
    : []
  return {
    agentId: agent.id,
    name: agent.name.trim() || 'Agent',
    instructions: agent.spec.instructions?.trim() ?? '',
    model: resolveRunModel(agent),
    cadence: on('triggers')
      ? ((): AgentTrigger => {
          const c = strField(h.triggers, 'cadence')
          return (AGENT_TRIGGERS as readonly string[]).includes(c) ? (c as AgentTrigger) : 'manual'
        })()
      : 'manual',
    tools: on('tools') ? normalizeToolGrants(h.tools) : { ...normalizeToolGrants(undefined), grants: noGrants() },
    memoryEnabled: on('memory'),
    skills: skills.slice(0, MAX_SKILLS).map((s) => cap(s, MAX_SKILL_CHARS)),
    knowledge: on('knowledge') ? cap(strField(h.knowledge, 'note'), MAX_KNOWLEDGE_CHARS) : ''
  }
}

/** All-off grants (Tools harness disabled → the agent runs tool-less). */
export function noGrants(): ToolGrants {
  const grants = {} as ToolGrants
  for (const key of TOOL_GRANT_KEYS) grants[key] = false
  return grants
}

/** Rebuild an Agent-shaped object from a deploy snapshot so the server runner can
 *  drive composeAgentSystemPrompt (which reads the harness) without the live doc.
 *  Cosmetic fields (accent/icon) are placeholders — nothing in a run reads them. */
export function agentFromDeploySpec(spec: AgentDeploySpec): Agent {
  return {
    id: spec.agentId,
    name: spec.name,
    accent: '#10b981',
    icon: 'i-lucide-brain-circuit',
    spec: {
      instructions: spec.instructions || undefined,
      harness: {
        model: { enabled: true, model: spec.model },
        memory: { enabled: spec.memoryEnabled },
        skills: { enabled: spec.skills.length > 0, items: spec.skills },
        tools: {
          enabled: true,
          grants: { ...spec.tools.grants },
          unattendedTrading: spec.tools.unattendedTrading,
          maxOrdersPerRun: spec.tools.maxOrdersPerRun,
          ...(spec.tools.dbConnectionId ? { dbConnectionId: spec.tools.dbConnectionId } : {}),
          ...(spec.tools.brokerConnectionId ? { brokerConnectionId: spec.tools.brokerConnectionId } : {})
        },
        knowledge: { enabled: !!spec.knowledge, note: spec.knowledge },
        triggers: { enabled: spec.cadence !== 'manual', cadence: spec.cadence }
      }
    },
    createdAt: 0,
    updatedAt: 0
  }
}
