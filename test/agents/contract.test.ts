// @vitest-environment node
//
// Pure-logic coverage for the agent contract: the harness catalog, a fresh spec,
// the "is this harness lit?" predicate that drives the radial, the configured-count
// summary, and the agent factory (accent cycling / defaults). These are the helpers
// the radial UI and the local store depend on.

import { describe, it, expect } from 'vitest'
import {
  HARNESSES,
  AGENT_ACCENTS,
  AGENT_ICONS,
  DEFAULT_AGENT_ICON,
  emptyAgentSpec,
  isHarnessConfigured,
  configuredCount,
  makeAgent,
  type HarnessKey
} from '~/agents/contract'

describe('HARNESSES catalog', () => {
  it('is the Core 6 with unique keys and icons', () => {
    expect(HARNESSES).toHaveLength(6)
    const keys = HARNESSES.map((h) => h.key)
    expect(new Set(keys).size).toBe(6)
    expect(keys).toEqual(['model', 'memory', 'skills', 'tools', 'knowledge', 'triggers'])
    for (const h of HARNESSES) expect(h.icon).toMatch(/^i-lucide-/)
  })
})

describe('AGENT_ICONS catalog', () => {
  it('is a non-empty set of unique lucide icons led by the default', () => {
    expect(AGENT_ICONS.length).toBeGreaterThan(1)
    expect(new Set(AGENT_ICONS).size).toBe(AGENT_ICONS.length)
    for (const ic of AGENT_ICONS) expect(ic).toMatch(/^i-lucide-/)
    expect(AGENT_ICONS[0]).toBe(DEFAULT_AGENT_ICON)
  })
})

describe('emptyAgentSpec', () => {
  it('has every harness present and disabled', () => {
    const spec = emptyAgentSpec()
    expect(Object.keys(spec.harness).sort()).toEqual(HARNESSES.map((h) => h.key).sort())
    for (const h of HARNESSES) expect(spec.harness[h.key].enabled).toBe(false)
  })

  it('returns a fresh object each call (no shared mutation)', () => {
    const a = emptyAgentSpec()
    a.harness.model.enabled = true
    expect(emptyAgentSpec().harness.model.enabled).toBe(false)
  })
})

describe('isHarnessConfigured', () => {
  it('is true only when enabled', () => {
    expect(isHarnessConfigured(undefined)).toBe(false)
    expect(isHarnessConfigured({ enabled: false })).toBe(false)
    expect(isHarnessConfigured({ enabled: true })).toBe(true)
    expect(isHarnessConfigured({ enabled: true, model: 'x' })).toBe(true)
  })
})

describe('configuredCount', () => {
  it('counts only enabled harnesses', () => {
    const spec = emptyAgentSpec()
    expect(configuredCount(spec)).toBe(0)
    spec.harness.model.enabled = true
    spec.harness.skills.enabled = true
    expect(configuredCount(spec)).toBe(2)
  })
})

describe('makeAgent', () => {
  it('builds a fresh agent with defaults and a cycled accent', () => {
    const a = makeAgent('id-1', 'Aurora', 0, 1000)
    expect(a).toMatchObject({
      id: 'id-1',
      name: 'Aurora',
      accent: AGENT_ACCENTS[0],
      icon: DEFAULT_AGENT_ICON,
      createdAt: 1000,
      updatedAt: 1000
    })
    expect(configuredCount(a.spec)).toBe(0)
  })

  it('cycles the accent by index and falls back to a default name', () => {
    const n = AGENT_ACCENTS.length
    expect(makeAgent('a', 'x', n).accent).toBe(AGENT_ACCENTS[0])
    expect(makeAgent('a', 'x', 1).accent).toBe(AGENT_ACCENTS[1])
    expect(makeAgent('a', '   ').name).toBe('New agent')
  })

  it('does not share harness state between two agents', () => {
    const a = makeAgent('a', 'A')
    const b = makeAgent('b', 'B')
    a.spec.harness.memory.enabled = true
    expect(b.spec.harness.memory.enabled).toBe(false)
  })
})

// Type-level sanity: every HarnessKey has an entry (compile-time guard, run-time noop).
describe('HarnessKey coverage', () => {
  it('every key resolves to a harness def', () => {
    const spec = emptyAgentSpec()
    const keys: HarnessKey[] = ['model', 'memory', 'skills', 'tools', 'knowledge', 'triggers']
    for (const k of keys) expect(spec.harness[k]).toBeDefined()
  })
})
