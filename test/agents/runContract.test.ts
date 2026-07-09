// @vitest-environment node
//
// Pure-logic coverage for the run contract: composing an agent's system prompt from
// its identity + *enabled* harness pieces, and resolving the concrete model id. This
// is what turns a built agent into an actual chat completion (useAgentRun drives the
// stream with these), so it must be deterministic and free of DOM/crypto/network.

import { describe, it, expect } from 'vitest'
import { makeAgent, type Agent } from '~/agents/contract'
import {
  composeSystemPrompt,
  resolveRunModel,
  DEFAULT_AGENT_RUN_MODEL
} from '~/agents/runContract'

function agent(mut: (a: Agent) => void): Agent {
  const a = makeAgent('id', 'Aurora', 0, 0)
  mut(a)
  return a
}

describe('composeSystemPrompt', () => {
  it('always states the agent identity by name', () => {
    const sys = composeSystemPrompt(makeAgent('id', 'Aurora', 0, 0))
    expect(sys).toContain('"Aurora"')
    expect(sys).toContain('autonomous AI agent')
  })

  it('falls back to a generic identity when unnamed', () => {
    // makeAgent never yields an empty name, but a persisted/edited one might.
    const a = makeAgent('id', 'x', 0, 0)
    a.name = '   '
    expect(composeSystemPrompt(a)).toContain('"the agent"')
  })

  it('includes instructions when set', () => {
    const sys = composeSystemPrompt(agent((a) => { a.spec.instructions = 'Only talk about trading.' }))
    expect(sys).toContain('# Instructions')
    expect(sys).toContain('Only talk about trading.')
  })

  it('omits a harness section when the harness is disabled', () => {
    const sys = composeSystemPrompt(agent((a) => {
      a.spec.harness.memory.note = 'journal'
      a.spec.harness.memory.enabled = false
    }))
    expect(sys).not.toContain('# Memory')
    expect(sys).not.toContain('journal')
  })

  it('includes the memory namespace when memory is enabled', () => {
    const sys = composeSystemPrompt(agent((a) => {
      a.spec.harness.memory.enabled = true
      a.spec.harness.memory.note = 'trading-journal'
    }))
    expect(sys).toContain('# Memory')
    expect(sys).toContain('trading-journal')
  })

  it('lists enabled skills and tools', () => {
    const sys = composeSystemPrompt(agent((a) => {
      a.spec.harness.skills.enabled = true
      a.spec.harness.skills.items = ['research', 'summarize']
      a.spec.harness.tools.enabled = true
      a.spec.harness.tools.items = ['web-search']
    }))
    expect(sys).toContain('# Skills')
    expect(sys).toContain('research, summarize')
    expect(sys).toContain('# Tools')
    expect(sys).toContain('web-search')
    // Tools are described, not executed, in this preview.
    expect(sys).toMatch(/execution isn't wired/i)
  })

  it('handles an enabled harness with no detail gracefully', () => {
    const sys = composeSystemPrompt(agent((a) => { a.spec.harness.skills.enabled = true }))
    expect(sys).toContain('# Skills')
  })
})

describe('resolveRunModel', () => {
  it('defaults when the Model harness is off', () => {
    expect(resolveRunModel(makeAgent('id', 'A', 0, 0))).toBe(DEFAULT_AGENT_RUN_MODEL)
  })

  it('uses the harness pick when enabled and valid', () => {
    const a = agent((x) => {
      x.spec.harness.model.enabled = true
      x.spec.harness.model.model = 'claude-opus-4-8'
    })
    expect(resolveRunModel(a)).toBe('claude-opus-4-8')
  })

  it('falls back to the default for an unknown/stale model id', () => {
    const a = agent((x) => {
      x.spec.harness.model.enabled = true
      x.spec.harness.model.model = 'gpt-4'
    })
    expect(resolveRunModel(a)).toBe(DEFAULT_AGENT_RUN_MODEL)
  })
})
