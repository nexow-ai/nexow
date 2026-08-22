// Context accounting: what the NEXT request will cost, and which turns get folded
// away when that approaches the budget. The composer badge and the auto-compact
// threshold both hang off these, so a wrong split here is either a thread that never
// compacts or one that quietly deletes the turn the user is mid-way through.
import { describe, it, expect } from 'vitest'
import {
  contextFillRatio,
  COPILOT_COMPACT_AUTO,
  COPILOT_COMPACT_KEEP,
  COPILOT_COMPACT_WARN,
  estimateContextTokens,
  estimateTokens,
  planCompaction
} from '~/copilot/copilotContext'
import type { CopilotMessage } from '~/copilot/copilotTypes'

const user = (id: string, text = 'hello'): CopilotMessage => ({
  id,
  role: 'user',
  parts: [{ type: 'text', text }]
})

const assistant = (id: string, text = 'there'): CopilotMessage => ({
  id,
  role: 'assistant',
  events: [{ id: `${id}-e`, type: 'text', text, done: true }],
  status: 'done'
})

/** A thread of `pairs` user/assistant exchanges: u0, a0, u1, a1, … */
const thread = (pairs: number): CopilotMessage[] =>
  Array.from({ length: pairs }, (_, i) => [user(`u${i}`), assistant(`a${i}`)]).flat()

describe('token estimation', () => {
  it('scales with content and never goes negative', () => {
    expect(estimateTokens(0)).toBe(0)
    expect(estimateTokens(-100)).toBe(0)
    expect(estimateTokens(350)).toBe(100)
    expect(estimateTokens(700)).toBeGreaterThan(estimateTokens(350))
  })

  it('is zero for an empty history and grows with it', () => {
    expect(estimateContextTokens([])).toBe(0)
    const one = estimateContextTokens([{ role: 'user', content: 'hi' }])
    const two = estimateContextTokens([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'a much longer reply than the question was' }
    ])
    expect(one).toBeGreaterThan(0)
    expect(two).toBeGreaterThan(one)
  })

  it('counts an inlined image payload — the thing that actually fills a thread', () => {
    const text = estimateContextTokens([{ role: 'user', content: [{ type: 'text', text: 'chart?' }] }])
    const image = estimateContextTokens([
      { role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'x'.repeat(20000) } }] }
    ])
    expect(image).toBeGreaterThan(text * 10)
  })
})

describe('contextFillRatio', () => {
  it('clamps to 0..1 and tolerates a zero limit', () => {
    expect(contextFillRatio(50_000, 200_000)).toBeCloseTo(0.25)
    expect(contextFillRatio(400_000, 200_000)).toBe(1)
    expect(contextFillRatio(-5, 200_000)).toBe(0)
    expect(contextFillRatio(100, 0)).toBe(0)
  })

  it('orders the two thresholds so warn always precedes auto', () => {
    expect(COPILOT_COMPACT_WARN).toBeLessThan(COPILOT_COMPACT_AUTO)
    expect(COPILOT_COMPACT_AUTO).toBeLessThan(1)
  })
})

describe('planCompaction', () => {
  it('does nothing to a short thread', () => {
    for (const pairs of [0, 1, 2]) {
      const msgs = thread(pairs)
      expect(planCompaction(msgs).drop).toEqual([])
      expect(planCompaction(msgs).keep).toBe(msgs)
    }
  })

  it('splits the transcript in two — nothing is lost or duplicated', () => {
    const msgs = thread(6) // 12 messages
    const { drop, keep } = planCompaction(msgs)
    expect([...drop, ...keep].map((m) => m.id)).toEqual(msgs.map((m) => m.id))
    expect(keep.length).toBeGreaterThanOrEqual(COPILOT_COMPACT_KEEP)
  })

  it('starts the kept part on a user turn, never a dangling answer', () => {
    // Odd tail: the cut lands on an assistant message and has to move forward, which
    // summarises one MORE message than the keep window nominally asks for.
    const msgs = [...thread(3), user('u-last')] // u0 a0 u1 a1 u2 a2 u-last
    const { drop, keep } = planCompaction(msgs)
    expect(keep[0]!.role).toBe('user')
    expect(keep.map((m) => m.id)).toEqual(['u2', 'a2', 'u-last'])
    expect(drop.map((m) => m.id)).toEqual(['u0', 'a0', 'u1', 'a1'])
  })

  it('always keeps the most recent exchange whole, whatever the parity', () => {
    for (const msgs of [thread(4), [...thread(4), user('u-odd')], [...thread(4), user('u-odd'), assistant('a-odd')]]) {
      const { keep } = planCompaction(msgs)
      const lastUser = msgs.map((m) => m.role).lastIndexOf('user')
      // Everything from the final question onward survives verbatim.
      expect(keep.map((m) => m.id)).toEqual(
        expect.arrayContaining(msgs.slice(lastUser).map((m) => m.id))
      )
    }
  })

  it('never drops the turn currently streaming', () => {
    const msgs = [...thread(5), user('u-live'), { ...assistant('a-live'), status: 'running' as const }]
    const { drop } = planCompaction(msgs)
    expect(drop.some((m) => m.id === 'a-live')).toBe(false)
    expect(drop.some((m) => m.id === 'u-live')).toBe(false)
  })

  it('refuses to summarise a single message — an AI call that saves nothing', () => {
    // 5 messages with keepRecent 4 leaves exactly one droppable turn.
    const msgs = [user('u0'), assistant('a0'), user('u1'), assistant('a1'), user('u2')]
    expect(planCompaction(msgs).drop).toEqual([])
  })

  it('folds a previous summary into the next one rather than chaining them', () => {
    const summary: CopilotMessage = {
      id: 's0',
      role: 'user',
      summary: { text: 'earlier work', droppedMessages: 8, tokensBefore: 90_000, tokensAfter: 4_000, at: 1 }
    }
    const msgs = [summary, ...thread(4)]
    const { drop, keep } = planCompaction(msgs)
    expect(drop[0]!.id).toBe('s0')
    expect(keep.some((m) => m.summary)).toBe(false)
  })

  it('honours a caller-supplied keep window', () => {
    const msgs = thread(6)
    const { keep } = planCompaction(msgs, 2)
    expect(keep.length).toBe(2)
  })
})
