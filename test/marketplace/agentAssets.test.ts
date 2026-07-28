// Publishing an agent must ship what it IS and none of what it is CONNECTED TO.
// These tests are the client half of that boundary (the SQL sanitizer enforces it
// independently); the install side is the same promise read backwards — a payload
// that tries to plant a connection id, or consent to trade unattended, must not be
// able to.

import { describe, it, expect } from 'vitest'
import { agentAssetPayload, agentInstallPlan, agentNeedsSetup } from '~/marketplace/agentAssets'
import { emptyAgentSpec, type Agent } from '~/agents/contract'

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
