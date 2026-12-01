// The deploy half of the Agents contract: structured tool grants + the validated
// snapshot. These are trust-boundary functions — validateAgentDeploySpec runs on
// every deploy AND before every sweep execution, and normalizeToolGrants absorbs
// legacy free-text records — so the properties under test are totality (never
// throw), conservative defaults, and cap enforcement.

import { describe, it, expect } from 'vitest'
import {
  AGENT_MAX_ORDERS_PER_RUN,
  AGENT_MEMORY_MAX_CHARS,
  agentFromDeploySpec,
  buildDeploySpec,
  cadenceToMs,
  capMemoryText,
  clampMaxOrders,
  defaultToolGrants,
  noGrants,
  normalizeToolGrants,
  TOOL_GRANT_KEYS,
  validateAgentDeploySpec
} from '~/agents/deployContract'
import { makeAgent } from '~/agents/contract'

const AGENT_ID = '3f2b8c9d-1e4a-4b6c-9d0e-5a7f8b9c0d1e'

function validInput(patch: Record<string, unknown> = {}) {
  return {
    agentId: AGENT_ID,
    name: 'Scout',
    instructions: 'Watch BTC.',
    model: 'claude-sonnet-5',
    cadence: '1h',
    tools: { enabled: true, grants: { web: true, market: true } },
    memoryEnabled: true,
    skills: ['ta'],
    knowledge: 'CME gaps',
    ...patch
  }
}

describe('normalizeToolGrants', () => {
  it('maps a legacy free-text {items} config to the conservative defaults', () => {
    const cfg = normalizeToolGrants({ enabled: true, items: ['python', 'sql'] })
    expect(cfg.grants).toEqual(defaultToolGrants())
    expect(cfg.grants.trading).toBe(false)
    expect(cfg.unattendedTrading).toBe(false)
    expect(cfg.maxOrdersPerRun).toBe(1)
  })

  it('is total over junk shapes', () => {
    for (const junk of [undefined, { enabled: true, grants: 'nope' }, { enabled: true, grants: 42 }, { enabled: false, grants: null }] as const) {
      expect(() => normalizeToolGrants(junk as never)).not.toThrow()
      expect(normalizeToolGrants(junk as never).grants).toEqual(defaultToolGrants())
    }
  })

  it('reads structured grants and drops unknown keys', () => {
    const cfg = normalizeToolGrants({
      enabled: true,
      grants: { web: false, trading: true, bogus: true },
      unattendedTrading: true,
      maxOrdersPerRun: 99,
      brokerConnectionId: 'conn-1'
    })
    expect(cfg.grants.web).toBe(false)
    expect(cfg.grants.trading).toBe(true)
    expect('bogus' in cfg.grants).toBe(false)
    expect(cfg.unattendedTrading).toBe(true)
    expect(cfg.maxOrdersPerRun).toBe(AGENT_MAX_ORDERS_PER_RUN)
    expect(cfg.brokerConnectionId).toBe('conn-1')
  })

  it('never keeps unattendedTrading when trading itself is off', () => {
    const cfg = normalizeToolGrants({ enabled: true, grants: { trading: false }, unattendedTrading: true })
    expect(cfg.unattendedTrading).toBe(false)
  })

  it('only accepts a literal boolean opt-in for unattended trading', () => {
    const cfg = normalizeToolGrants({ enabled: true, grants: { trading: true }, unattendedTrading: 'yes' })
    expect(cfg.unattendedTrading).toBe(false)
  })
})

describe('clampMaxOrders', () => {
  it('clamps into 1..AGENT_MAX_ORDERS_PER_RUN and tolerates junk', () => {
    expect(clampMaxOrders(0)).toBe(1)
    expect(clampMaxOrders(-5)).toBe(1)
    expect(clampMaxOrders(3)).toBe(3)
    expect(clampMaxOrders(999)).toBe(AGENT_MAX_ORDERS_PER_RUN)
    expect(clampMaxOrders('nope')).toBe(1)
    expect(clampMaxOrders(undefined)).toBe(1)
  })
})

describe('validateAgentDeploySpec', () => {
  it('accepts a well-formed spec', () => {
    const res = validateAgentDeploySpec(validInput())
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.spec.agentId).toBe(AGENT_ID)
      // A legacy Claude id runs on its family's catalog slug.
      expect(res.spec.model).toBe('anthropic/claude-sonnet-5.5')
      expect(res.spec.cadence).toBe('1h')
      expect(res.spec.tools.grants.market).toBe(true)
    }
  })

  it('never throws on junk', () => {
    for (const junk of [null, undefined, 42, 'spec', [], {}, { agentId: 'x' }, { agentId: AGENT_ID }]) {
      expect(() => validateAgentDeploySpec(junk)).not.toThrow()
      expect(validateAgentDeploySpec(junk).ok).toBe(false)
    }
  })

  it('rejects a non-UUID agent id and a missing name', () => {
    expect(validateAgentDeploySpec(validInput({ agentId: 'DROP TABLE' })).ok).toBe(false)
    expect(validateAgentDeploySpec(validInput({ name: '   ' })).ok).toBe(false)
  })

  it('falls back to the default model and rejects an unknown cadence', () => {
    const res = validateAgentDeploySpec(validInput({ model: 'gpt-99' }))
    expect(res.ok && res.spec.model === 'anthropic/claude-haiku-5.5').toBe(true)
    expect(validateAgentDeploySpec(validInput({ cadence: '7m' })).ok).toBe(false)
  })

  it('requires a broker connection for unattended trading', () => {
    const noConn = validateAgentDeploySpec(validInput({
      tools: { enabled: true, grants: { trading: true }, unattendedTrading: true }
    }))
    expect(noConn.ok).toBe(false)
    const withConn = validateAgentDeploySpec(validInput({
      tools: { enabled: true, grants: { trading: true }, unattendedTrading: true, brokerConnectionId: 'c1' }
    }))
    expect(withConn.ok && withConn.spec.tools.unattendedTrading).toBe(true)
  })

  it('caps instructions, skills and knowledge sizes', () => {
    const res = validateAgentDeploySpec(validInput({
      instructions: 'x'.repeat(20_000),
      skills: Array.from({ length: 50 }, (_, i) => `s${i}`.repeat(100)),
      knowledge: 'k'.repeat(9_000)
    }))
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.spec.instructions.length).toBeLessThanOrEqual(8000)
      expect(res.spec.skills.length).toBeLessThanOrEqual(20)
      for (const s of res.spec.skills) expect(s.length).toBeLessThanOrEqual(80)
      expect(res.spec.knowledge.length).toBeLessThanOrEqual(2000)
    }
  })
})

describe('buildDeploySpec', () => {
  it('reads only ENABLED harnesses (disabled tools → all grants off)', () => {
    const a = makeAgent(AGENT_ID, 'Scout', 0, 1)
    a.spec.harness.triggers = { enabled: true, cadence: '4h' }
    a.spec.harness.model = { enabled: true, model: 'claude-haiku-4-5' }
    // tools harness stays disabled
    const spec = buildDeploySpec(a)
    expect(spec.cadence).toBe('4h')
    expect(spec.model).toBe('anthropic/claude-haiku-5.5')
    expect(Object.values(spec.tools.grants).every((v) => v === false)).toBe(true)
    expect(spec.memoryEnabled).toBe(false)
  })

  it('round-trips through validateAgentDeploySpec', () => {
    const a = makeAgent(AGENT_ID, 'Scout', 0, 1)
    a.spec.instructions = 'Do the thing.'
    a.spec.harness.tools = { enabled: true, grants: { web: true, signals: true } }
    a.spec.harness.memory = { enabled: true, note: 'scout' }
    const res = validateAgentDeploySpec(buildDeploySpec(a))
    expect(res.ok).toBe(true)
    if (res.ok) expect(res.spec.memoryEnabled).toBe(true)
  })
})

describe('agentFromDeploySpec', () => {
  it('rebuilds an agent whose harness drives the same tool config', () => {
    const res = validateAgentDeploySpec(validInput())
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const agent = agentFromDeploySpec(res.spec)
    expect(agent.id).toBe(AGENT_ID)
    expect(agent.spec.harness.memory!.enabled).toBe(true)
    expect(normalizeToolGrants(agent.spec.harness.tools).grants).toEqual(res.spec.tools.grants)
    expect(agent.spec.harness.triggers!.cadence).toBe('1h')
  })
})

describe('cadenceToMs / capMemoryText / noGrants', () => {
  it('maps cadences to sweep intervals ("manual" → null)', () => {
    expect(cadenceToMs('manual')).toBeNull()
    expect(cadenceToMs('15m')).toBe(15 * 60_000)
    expect(cadenceToMs('1d')).toBe(24 * 60 * 60_000)
  })

  it('caps memory keeping the tail (newest notes)', () => {
    const text = `${'old '.repeat(3000)}NEWEST`
    const capped = capMemoryText(text)
    expect(capped.length).toBe(AGENT_MEMORY_MAX_CHARS)
    expect(capped.endsWith('NEWEST')).toBe(true)
    expect(capMemoryText('short')).toBe('short')
  })

  it('noGrants covers every grant key, off', () => {
    const grants = noGrants()
    for (const key of TOOL_GRANT_KEYS) expect(grants[key]).toBe(false)
  })
})
