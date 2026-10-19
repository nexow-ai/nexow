// Capturing a live agent as a publishable payload, and turning a published one back
// into an agent the installer owns.
//
// The agent analog of botAssets.ts, and the client half of a privacy boundary the
// server sanitizer (sanitize_agent_payload) enforces independently. What describes
// the agent travels — model, instructions, skills, which tool families it uses, its
// cadence, the author's harness notes. What belongs to the AUTHOR'S ACCOUNT does
// not:
//
//   dbConnectionId / brokerConnectionId   the author's stored cloud credentials
//   unattendedTrading / maxOrdersPerRun   consent to trade with nobody watching —
//                                         an installer has to give that themselves,
//                                         deliberately, in their own harness
//   memory                                lives in agent-memory docs, never the spec
//
// An installed agent therefore arrives fully described and NOT deployed: its tool
// grants are there, but the connections behind them are empty and unattended trading
// is off, so the first run is always something its new owner chose.
//
// Pure and DOM-free, like the rest of app/marketplace — unit-tested in
// test/marketplace/agentAssets.test.ts.

import {
  AGENT_ICONS,
  AGENT_TRIGGERS,
  DEFAULT_AGENT_ICON,
  HARNESSES,
  emptyAgentSpec,
  isAgentModel,
  makeAgent,
  type Agent,
  type AgentSpec,
  type AgentTrigger,
  type HarnessConfig,
  type HarnessKey
} from '~/agents/contract'
import { TOOL_GRANT_KEYS, normalizeToolGrants, type ToolGrantKey } from '~/agents/deployContract'
import type { AgentAssetArtifact } from '~/marketplace/assetTypes'

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.slice(0, max) : ''
}

/** The tool families a harness has switched on, as plain keys. */
function enabledGrants(cfg: unknown): string[] {
  const { grants } = normalizeToolGrants(isObject(cfg) ? (cfg as HarnessConfig) : undefined)
  return TOOL_GRANT_KEYS.filter((k) => grants[k])
}

/**
 * Snapshot a saved agent as a publishable payload, or null when there is nothing
 * worth publishing (no instructions and no harness switched on — an empty shell).
 */
export function agentAssetPayload(agent: Pick<Agent, 'name' | 'icon' | 'accent' | 'spec'>): AgentAssetArtifact | null {
  const spec = agent.spec ?? emptyAgentSpec()
  const harness = spec.harness ?? ({} as AgentSpec['harness'])

  const harnesses = HARNESSES.filter((h) => harness[h.key]?.enabled === true).map((h) => h.key as string)
  const instructions = text(spec.instructions, 8000).trim()
  if (!instructions && !harnesses.length) return null

  // The author's per-harness prose: it explains what the agent is FOR, which is
  // exactly what an installer needs and contains nothing account-specific.
  const notes: Record<string, string> = {}
  for (const h of HARNESSES) {
    const note = text(harness[h.key]?.note, 2000).trim()
    if (note) notes[h.key] = note
  }

  const model = text(harness.model?.model, 40)
  const cadence = text(harness.triggers?.cadence, 12)
  const skills = Array.isArray(harness.skills?.items)
    ? (harness.skills.items as unknown[]).filter((s): s is string => typeof s === 'string').slice(0, 20)
    : []

  return {
    kind: 'agent',
    title: agent.name,
    ...(agent.icon ? { icon: agent.icon } : {}),
    ...(agent.accent ? { accent: agent.accent } : {}),
    instructions,
    ...(isAgentModel(model) ? { model } : {}),
    cadence: (AGENT_TRIGGERS as readonly string[]).includes(cadence) ? cadence : 'manual',
    skills,
    grants: enabledGrants(harness.tools),
    harnesses,
    ...(Object.keys(notes).length ? { notes } : {})
  }
}

/** What an installed agent is created from (name + the spec to patch onto it). */
export interface AgentInstallPlan {
  name: string
  icon: string
  accent?: string
  spec: AgentSpec
}

/**
 * Map a published agent back to a creatable one. Total — an unknown model or
 * cadence falls back to a safe default rather than rejecting the install — but
 * strictly additive: the resulting spec can only ever contain fields this function
 * builds, which is what keeps a hand-crafted payload from smuggling in a connection
 * id or an unattended-trading flag.
 */
export function agentInstallPlan(artifact: AgentAssetArtifact, fallbackName = ''): AgentInstallPlan | null {
  const instructions = text(artifact.instructions, 8000).trim()
  const enabled = new Set(
    (Array.isArray(artifact.harnesses) ? artifact.harnesses : []).filter(
      (k): k is HarnessKey => HARNESSES.some((h) => h.key === k)
    )
  )
  if (!instructions && !enabled.size) return null

  const spec = emptyAgentSpec()
  spec.instructions = instructions

  const notes = isObject(artifact.notes) ? artifact.notes : {}
  for (const h of HARNESSES) {
    const note = text(notes[h.key], 2000).trim()
    spec.harness[h.key] = {
      enabled: enabled.has(h.key),
      ...(note ? { note } : {})
    }
  }

  const model = text(artifact.model, 40)
  if (isAgentModel(model)) spec.harness.model.model = model

  const cadence = text(artifact.cadence, 12)
  spec.harness.triggers.cadence = ((AGENT_TRIGGERS as readonly string[]).includes(cadence)
    ? cadence
    : 'manual') as AgentTrigger

  const skills = (Array.isArray(artifact.skills) ? artifact.skills : [])
    .filter((s): s is string => typeof s === 'string' && !!s.trim())
    .slice(0, 20)
  if (skills.length) spec.harness.skills.items = skills

  // Grants travel; the CONNECTIONS behind them and the unattended-trading consent
  // never do. normalizeToolGrants fills the rest with its safe defaults.
  const granted = new Set(
    (Array.isArray(artifact.grants) ? artifact.grants : []).filter((k): k is ToolGrantKey =>
      (TOOL_GRANT_KEYS as string[]).includes(k)
    )
  )
  const grants = Object.fromEntries(TOOL_GRANT_KEYS.map((k) => [k, granted.has(k)]))
  spec.harness.tools.grants = grants
  spec.harness.tools.unattendedTrading = false

  const icon = text(artifact.icon, 48)
  return {
    name: (artifact.title || fallbackName).trim() || 'Installed agent',
    icon: (AGENT_ICONS as readonly string[]).includes(icon) ? icon : DEFAULT_AGENT_ICON,
    ...(/^#[0-9a-f]{6}$/i.test(text(artifact.accent, 9)) ? { accent: artifact.accent } : {}),
    spec
  }
}

/**
 * The plan as a full Agent record for the converter (fromAgent), under a fresh id. An
 * installed legacy agent is materialised as an app WIDGET from this — the Agents panel
 * it used to land in is gone (plan Part M5).
 */
export function agentFromPlan(plan: AgentInstallPlan, id: string, at: number): Agent {
  const agent = makeAgent(id, plan.name, 0, at)
  return {
    ...agent,
    icon: plan.icon,
    ...(plan.accent ? { accent: plan.accent } : {}),
    spec: plan.spec
  }
}

/** True when the installed copy still needs the installer's own cloud connection
 *  before its deployed runs can do what the author's did. */
export function agentNeedsSetup(artifact: Pick<AgentAssetArtifact, 'grants'>): boolean {
  const grants = Array.isArray(artifact.grants) ? artifact.grants : []
  return grants.includes('db') || grants.includes('account') || grants.includes('trading')
}
