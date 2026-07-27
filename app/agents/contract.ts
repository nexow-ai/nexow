// The Agents feature: rich AI "entities" that carry a harness — long-term memory,
// skills, model, tools, knowledge, triggers — arranged on a circle around a central
// agent icon. Unlike Bots (declarative processors), an agent runs a REAL tool loop:
// interactively in the Test tab (runCopilotAgentLoop in the browser), and deployed
// via agent_deployments + the agents:tick sweep (see deployContract.ts and
// server/utils/agentRunner.ts) on the agent's trigger cadence.
//
// This module is the pure, DOM-free, dependency-free leaf: types + the harness
// catalog + small helpers. It's shared by the store (agentDb / useAgents), the
// radial UI, and (later) codegen/runtime without import cycles — same discipline as
// app/bots/contract.ts. Keep it side-effect-free and unit-testable (no crypto/Date;
// callers pass `id`/`now` in).

/** The six harness pieces that orbit the central agent icon (array order = ring order). */
export type HarnessKey = 'model' | 'memory' | 'skills' | 'tools' | 'knowledge' | 'triggers'

export interface HarnessDef {
  key: HarnessKey
  /** Lucide icon for the orbiting node. Label comes from i18n `agents.harness.<key>`. */
  icon: string
}

/** The Core 6, in ring order (first node at the top, going clockwise). */
export const HARNESSES: HarnessDef[] = [
  { key: 'model', icon: 'i-lucide-cpu' },
  { key: 'memory', icon: 'i-lucide-database' },
  { key: 'skills', icon: 'i-lucide-wand-sparkles' },
  { key: 'tools', icon: 'i-lucide-wrench' },
  { key: 'knowledge', icon: 'i-lucide-book-open' },
  { key: 'triggers', icon: 'i-lucide-zap' }
]

/** Per-harness config. `enabled` gates the radial's ring + connector line; the rest
 *  is harness-specific and free-form so the shape can grow without a migration. */
export interface HarnessConfig {
  enabled: boolean
  [k: string]: unknown
}

export type HarnessMap = Record<HarnessKey, HarnessConfig>

/** The declarative spec — what buildDeploySpec snapshots into a deployment. */
export interface AgentSpec {
  harness: HarnessMap
  instructions?: string
}

export interface Agent {
  /** Stable unique id (crypto.randomUUID()); the IndexedDB key. */
  id: string
  name: string
  /** Hex accent driving the radial's tint / ring / glow. */
  accent: string
  /** Center "entity" glyph. */
  icon: string
  spec: AgentSpec
  createdAt: number
  updatedAt: number
}

/** Models the Model harness can pick (latest Claude family). */
export const AGENT_MODELS = [
  'claude-opus-4-8',
  'claude-sonnet-5',
  'claude-haiku-4-5',
  'claude-fable-5'
] as const
export type AgentModel = (typeof AGENT_MODELS)[number]

/** Whether an id is a model the Agents runner offers — guards a body-supplied model on the
 *  platform run route so a caller can't pin an arbitrary/expensive model. */
export function isAgentModel(id: string): id is AgentModel {
  return (AGENT_MODELS as readonly string[]).includes(id)
}

/** Trigger cadences the Triggers harness can pick (mirrors bot schedules + manual). */
export const AGENT_TRIGGERS = ['manual', '15m', '1h', '4h', '1d'] as const
export type AgentTrigger = (typeof AGENT_TRIGGERS)[number]

/** Accent palette for new agents (cycled by creation index). */
export const AGENT_ACCENTS = [
  '#10b981', '#6366f1', '#f59e0b', '#ec4899', '#06b6d4', '#a855f7'
] as const

/** Default center glyph for a new agent. */
export const DEFAULT_AGENT_ICON = 'i-lucide-brain-circuit'

/** Center-glyph choices offered in the builder's identity picker (first = default). */
export const AGENT_ICONS = [
  'i-lucide-brain-circuit',
  'i-lucide-bot',
  'i-lucide-sparkles',
  'i-lucide-orbit',
  'i-lucide-atom',
  'i-lucide-radar',
  'i-lucide-compass',
  'i-lucide-rocket',
  'i-lucide-shield',
  'i-lucide-gem'
] as const
export type AgentIcon = (typeof AGENT_ICONS)[number]

/** A fresh spec: every harness present but disabled. */
export function emptyAgentSpec(): AgentSpec {
  const harness = {} as HarnessMap
  for (const h of HARNESSES) harness[h.key] = { enabled: false }
  return { harness }
}

/** True when a harness is set up — its ring + connector line should light up. */
export function isHarnessConfigured(cfg?: HarnessConfig): boolean {
  return !!cfg?.enabled
}

/** How many of the Core 6 are configured (for the "N/6 wired" summary). */
export function configuredCount(spec: AgentSpec): number {
  return HARNESSES.reduce((n, h) => n + (isHarnessConfigured(spec.harness[h.key]) ? 1 : 0), 0)
}

/** Build a new agent with a fresh spec and a cycled accent. `id`/`now` are passed
 *  in so this stays pure (the composable supplies crypto.randomUUID() / Date.now()). */
export function makeAgent(id: string, name: string, index = 0, now = 0): Agent {
  return {
    id,
    name: name.trim() || 'New agent',
    accent: AGENT_ACCENTS[index % AGENT_ACCENTS.length]!,
    icon: DEFAULT_AGENT_ICON,
    spec: emptyAgentSpec(),
    createdAt: now,
    updatedAt: now
  }
}
