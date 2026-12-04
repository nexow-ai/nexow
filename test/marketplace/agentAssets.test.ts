// Publishing an agent must ship what it IS and none of what it is CONNECTED TO.
// These tests are the client half of that boundary (the SQL sanitizer enforces it
// independently); the install side is the same promise read backwards — a payload
// that tries to plant a connection id, or consent to trade unattended, must not be
// able to.

import { describe, it, expect } from 'vitest'
import { agentAssetPayload, agentFromPlan, agentInstallPlan, agentNeedsSetup } from '~/marketplace/agentAssets'
import { fromAgent, LEGACY_AGENT_DOC_PATH } from '~/widgets/apps/convert/fromAgent'
import { README_PATH } from '~/widgets/apps/convert/fromBot'
import { MANIFEST_PATH, validateFiles } from '~/widgets/files'
import { parseManifest } from '~/widgets/apps/manifest'
import { emptyAgentSpec, type Agent } from '~/agents/contract'

/** The validated manifest a tree's app.json holds (throws on an invalid one). */
function manifestFrom(text: string) {
  const parsed = parseManifest(text)
  if (!parsed.ok) throw new Error(`invalid app.json: ${JSON.stringify(parsed.issues)}`)
  return parsed.manifest
}

function agent(over: Partial<Agent> = {}): Agent {
  const spec = emptyAgentSpec()
  spec.instructions = 'Watch BTC funding and tell me when it flips negative.'
  spec.harness.model = { enabled: true, model: 'claude-sonnet-5', note: 'fast enough' }
  spec.harness.tools = {
    enabled: true,
    grants: { web: true, market: true, account: true, db: false, vector: false, social: false, widgets: false, signals: true, trading: false },
    // The author's own infrastructure — none of this may travel.
    dbConnectionId: 'conn-db-private',
    brokerConnectionId: 'conn-broker-private',
    unattendedTrading: true,
    maxOrdersPerRun: 3
  }
  spec.harness.skills = { enabled: true, items: ['funding-analysis', 'alerting'] }
  spec.harness.triggers = { enabled: true, cadence: '1h' }
  return {
    id: 'a1',
    name: 'Funding watcher',
    accent: '#10b981',
    icon: 'i-lucide-radar',
    spec,
    createdAt: 0,
    updatedAt: 0,
    ...over
  }
}

describe('agentAssetPayload', () => {
  it('carries the harness that describes the agent', () => {
    const payload = agentAssetPayload(agent())!
    expect(payload.kind).toBe('agent')
    expect(payload.title).toBe('Funding watcher')
    expect(payload.instructions).toContain('BTC funding')
    expect(payload.model).toBe('claude-sonnet-5')
    expect(payload.cadence).toBe('1h')
    expect(payload.skills).toEqual(['funding-analysis', 'alerting'])
    expect(payload.grants.sort()).toEqual(['account', 'market', 'signals', 'web'])
    expect(payload.harnesses.sort()).toEqual(['model', 'skills', 'tools', 'triggers'])
    expect(payload.notes?.model).toBe('fast enough')
  })

  it('never carries the author’s connections or their unattended-trading consent', () => {
    const serialized = JSON.stringify(agentAssetPayload(agent()))
    expect(serialized).not.toContain('conn-db-private')
    expect(serialized).not.toContain('conn-broker-private')
    expect(serialized).not.toContain('unattendedTrading')
    expect(serialized).not.toContain('maxOrdersPerRun')
  })

  it('falls back to a safe cadence and drops a model this build does not know', () => {
    const a = agent()
    a.spec.harness.model.model = 'gpt-9'
    a.spec.harness.triggers.cadence = 'every-other-tuesday'
    const payload = agentAssetPayload(a)!
    expect(payload.model).toBeUndefined()
    expect(payload.cadence).toBe('manual')
  })

  it('refuses an empty shell — no instructions and nothing switched on', () => {
    expect(agentAssetPayload({ name: 'Blank', icon: '', accent: '', spec: emptyAgentSpec() })).toBeNull()
  })
})

describe('agentInstallPlan', () => {
  it('rebuilds a runnable spec from a published payload', () => {
    const plan = agentInstallPlan(agentAssetPayload(agent())!)!
    expect(plan.name).toBe('Funding watcher')
    expect(plan.icon).toBe('i-lucide-radar')
    expect(plan.accent).toBe('#10b981')
    expect(plan.spec.instructions).toContain('BTC funding')
    expect(plan.spec.harness.model.model).toBe('claude-sonnet-5')
    expect(plan.spec.harness.triggers.cadence).toBe('1h')
    expect(plan.spec.harness.skills.items).toEqual(['funding-analysis', 'alerting'])
    expect(plan.spec.harness.tools.enabled).toBe(true)
    expect(plan.spec.harness.knowledge.enabled).toBe(false)
  })

  it('installs the tool grants but never the consent to act unattended', () => {
    const plan = agentInstallPlan(agentAssetPayload(agent())!)!
    const grants = plan.spec.harness.tools.grants as Record<string, boolean>
    expect(grants.market).toBe(true)
    expect(grants.trading).toBe(false)
    expect(plan.spec.harness.tools.unattendedTrading).toBe(false)
  })

  it('cannot be made to smuggle a connection id through a hand-crafted payload', () => {
    const hostile = {
      ...agentAssetPayload(agent())!,
      // Fields the type does not have, as a raw payload off the wire would carry.
      dbConnectionId: 'attacker-conn',
      brokerConnectionId: 'attacker-broker',
      unattendedTrading: true
    } as never
    const plan = agentInstallPlan(hostile)!
    const serialized = JSON.stringify(plan.spec)
    expect(serialized).not.toContain('attacker-conn')
    expect(serialized).not.toContain('attacker-broker')
    expect(plan.spec.harness.tools.unattendedTrading).toBe(false)
  })

  it('falls back on an unknown icon and a malformed accent', () => {
    const payload = { ...agentAssetPayload(agent())!, icon: 'i-lucide-not-a-real-icon', accent: 'red' }
    const plan = agentInstallPlan(payload)!
    expect(plan.icon).toBe('i-lucide-brain-circuit')
    expect(plan.accent).toBeUndefined()
  })

  it('returns null when there is nothing to install', () => {
    expect(
      agentInstallPlan({ kind: 'agent', title: '', instructions: '', cadence: 'manual', skills: [], grants: [], harnesses: [] })
    ).toBeNull()
  })
})

describe('agentNeedsSetup', () => {
  it('flags the grants that are useless without the installer’s own accounts', () => {
    expect(agentNeedsSetup({ grants: ['db'] })).toBe(true)
    expect(agentNeedsSetup({ grants: ['account'] })).toBe(true)
    expect(agentNeedsSetup({ grants: ['trading'] })).toBe(true)
    expect(agentNeedsSetup({ grants: ['web', 'market'] })).toBe(false)
    expect(agentNeedsSetup({ grants: [] })).toBe(false)
  })
})

// A legacy listing installs as an app WIDGET now (plan Part M5): the plan becomes a
// fresh Agent record for the agent → widget converter, undeployed, with the grants
// intact and nothing of the author's behind them.
describe('install yields a converted widget', () => {
  const fileOf = (files: { path: string; code: string }[], path: string) => files.find((f) => f.path === path)?.code ?? ''
  const NEW_ID = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'

  it('converts into an app tree under the minted id, with the harness and none of the author\'s connections', () => {
    const plan = agentInstallPlan(agentAssetPayload(agent())!, 'fallback')!
    const installed = agentFromPlan(plan, NEW_ID, 5_000)
    expect(installed).toMatchObject({ id: NEW_ID, name: 'Funding watcher', icon: 'i-lucide-radar', accent: '#10b981', createdAt: 5_000, updatedAt: 5_000 })
    expect(installed.spec).toBe(plan.spec)

    const out = fromAgent({ agentId: NEW_ID, agent: installed, deploy: null })
    expect(validateFiles(out.files)).toBeNull()
    expect(out.title).toBe('Funding watcher')
    expect(out.legacyTopic).toBe(`agent:${NEW_ID}`)
    const m = manifestFrom(fileOf(out.files, MANIFEST_PATH))
    expect(m.legacy).toMatchObject({ kind: 'agent', id: NEW_ID, cadence: '1h' })
    expect(m.jobs).toEqual({ run: { schedule: '1h' } })
    // The deploy spec runs on the platform slug the legacy id normalises to.
    expect(m.permissions?.ai).toMatchObject({ models: ['anthropic/claude-sonnet-5.5'], webSearch: true })
    // The account grant travelled, the connection behind it did not — so no grant, no
    // trading opt-in, and the author's ids appear nowhere in the tree.
    expect(m.permissions?.connections).toBeUndefined()
    expect(m.permissions?.trading).toBeUndefined()
    for (const f of out.files) {
      expect(f.code).not.toContain('conn-db-private')
      expect(f.code).not.toContain('conn-broker-private')
    }
    expect(fileOf(out.files, LEGACY_AGENT_DOC_PATH)).toContain('"unattendedTrading": false')
    expect(fileOf(out.files, README_PATH)).toContain('Funding watcher')
  })

  it('a plan without an accent keeps the default palette colour', () => {
    const plan = agentInstallPlan({ kind: 'agent', title: 'Plain', instructions: 'Do things.', harnesses: ['model'], grants: [], skills: [], cadence: 'manual' })!
    const installed = agentFromPlan(plan, NEW_ID, 1)
    expect(installed.accent).toMatch(/^#[0-9a-f]{6}$/i)
    const m = fromAgent({ agentId: NEW_ID, agent: installed, deploy: null }).manifest
    expect(m.jobs).toBeUndefined()
  })
})
