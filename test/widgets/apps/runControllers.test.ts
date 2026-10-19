// The registry behind the agent Test tab's Stop button — and App Lock's cutoff.
// Split out of useAgentRun so App Lock can reach it without importing the agent
// runtime, which is exactly why it needs tests of its own: nothing else here pins
// that abortAllAgentRuns() hits every live run and leaves settled ones alone.

import { describe, it, expect, beforeEach } from 'vitest'
import {
  abortAgentRun,
  abortAllAgentRuns,
  clearAgentRunController,
  setAgentRunController
} from '~/widgets/apps/runControllers'

// Module scope survives between tests; a run left registered would be aborted by the
// next test's abortAll and read as a false pass.
beforeEach(() => {
  clearAgentRunController('a')
  clearAgentRunController('b')
})

describe('agent run controllers', () => {
  it('aborts one agent without touching the others', () => {
    const a = new AbortController()
    const b = new AbortController()
    setAgentRunController('a', a)
    setAgentRunController('b', b)

    abortAgentRun('a')

    expect(a.signal.aborted).toBe(true)
    expect(b.signal.aborted).toBe(false)
  })

  it('is a no-op for an agent with no run in flight', () => {
    expect(() => abortAgentRun('nobody')).not.toThrow()
  })

  it('abortAllAgentRuns stops every live run', () => {
    const a = new AbortController()
    const b = new AbortController()
    setAgentRunController('a', a)
    setAgentRunController('b', b)

    abortAllAgentRuns()

    expect(a.signal.aborted).toBe(true)
    expect(b.signal.aborted).toBe(true)
  })

  it('leaves a settled run alone once it has been cleared', () => {
    const done = new AbortController()
    setAgentRunController('a', done)
    clearAgentRunController('a')

    abortAllAgentRuns()

    expect(done.signal.aborted).toBe(false)
  })

  it('replaces the controller when an agent starts a second turn', () => {
    const first = new AbortController()
    const second = new AbortController()
    setAgentRunController('a', first)
    setAgentRunController('a', second)

    abortAgentRun('a')

    // Only the live turn is cancelled — the previous controller already settled.
    expect(second.signal.aborted).toBe(true)
    expect(first.signal.aborted).toBe(false)
  })
})
