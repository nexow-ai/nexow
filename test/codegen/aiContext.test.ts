// @vitest-environment node
//
// The context rules the Copilot and the widget builder BOTH run on. Each has its own
// message shape, its own transport and its own budget, and the one thing they must not
// disagree about is when a conversation is too big and which turns go. The Copilot's
// own suite covers this through its adapter (test/copilot/copilotContext.test.ts); what
// is pinned here is that the rule is genuinely shape-agnostic — it takes a widget chat
// message just as readily, which is the claim that made it shared in the first place.

import { describe, it, expect } from 'vitest'
import {
  CONTEXT_COMPACT_AUTO,
  CONTEXT_COMPACT_KEEP,
  CONTEXT_COMPACT_OFFER,
  CONTEXT_COMPACT_WARN,
  contextFillRatio,
  estimateContextTokens,
  estimateTokens,
  planCompaction
} from '~/codegen/aiContext'
import type { WidgetChatMessage } from '~/widgets/db'

/** A widget-builder thread: `content` strings, no `parts`, no `events`. */
const widgetThread = (turns: number): WidgetChatMessage[] =>
  Array.from({ length: turns }, (_, i) => [
    { id: `u${i}`, role: 'user' as const, content: `question ${i}` },
    { id: `a${i}`, role: 'assistant' as const, content: `answer ${i}` }
  ]).flat()

describe('token estimation', () => {
  it('scales with content and never goes negative', () => {
    expect(estimateTokens(0)).toBe(0)
    expect(estimateTokens(-100)).toBe(0)
    expect(estimateTokens(350)).toBe(100)
    expect(estimateContextTokens([])).toBe(0)
  })

  it('counts an inlined image payload — the thing that actually fills a thread', () => {
    const text = estimateContextTokens([{ role: 'user', content: [{ type: 'text', text: 'chart?' }] }])
    const image = estimateContextTokens([
      { role: 'user', content: [{ type: 'image', source: { type: 'base64', data: 'x'.repeat(20000) } }] }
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

  it('orders the three levels: offer, then warn, then fold', () => {
    // Offering the fold is not a warning — the button shows up long before the meter
    // turns amber, or a control that could have saved money arrives only once the
    // expensive turns are already paid for.
    expect(CONTEXT_COMPACT_OFFER).toBeLessThan(CONTEXT_COMPACT_WARN)
    expect(CONTEXT_COMPACT_WARN).toBeLessThan(CONTEXT_COMPACT_AUTO)
    expect(CONTEXT_COMPACT_AUTO).toBeLessThan(1)
  })
})

describe('planCompaction — one rule, either message shape', () => {
  it('splits a widget-builder thread without knowing anything about it', () => {
    const msgs = widgetThread(6) // 12 messages
    const { drop, keep } = planCompaction(msgs)
    expect([...drop, ...keep].map((m) => m.id)).toEqual(msgs.map((m) => m.id))
    expect(keep.length).toBeGreaterThanOrEqual(CONTEXT_COMPACT_KEEP)
    expect(keep[0]!.role).toBe('user')
  })

  it('does nothing to a short thread', () => {
    for (const turns of [0, 1, 2]) {
      const msgs = widgetThread(turns)
      expect(planCompaction(msgs).drop).toEqual([])
      expect(planCompaction(msgs).keep).toBe(msgs)
    }
  })

  it('always keeps the most recent exchange whole, whatever the parity', () => {
    const odd = [...widgetThread(4), { id: 'u-last', role: 'user' as const, content: 'one more' }]
    for (const msgs of [widgetThread(4), odd]) {
      const { keep } = planCompaction(msgs)
      const lastUser = msgs.map((m) => m.role).lastIndexOf('user')
      expect(keep.map((m) => m.id)).toEqual(
        expect.arrayContaining(msgs.slice(lastUser).map((m) => m.id))
      )
    }
  })

  it('folds an earlier summary into the next one rather than chaining them', () => {
    const summary: WidgetChatMessage = {
      id: 's0',
      role: 'user',
      content: 'earlier work',
      summary: { droppedMessages: 8, tokensBefore: 90_000, tokensAfter: 4_000, at: 1 }
    }
    const msgs = [summary, ...widgetThread(4)]
    const { drop, keep } = planCompaction(msgs)
    expect(drop[0]!.id).toBe('s0')
    expect(keep.some((m) => m.summary)).toBe(false)
  })

  it('refuses to summarise a single message — an AI call that saves nothing', () => {
    const msgs = [
      { id: 'u0', role: 'user' as const, content: 'a' },
      { id: 'a0', role: 'assistant' as const, content: 'b' },
      { id: 'u1', role: 'user' as const, content: 'c' },
      { id: 'a1', role: 'assistant' as const, content: 'd' },
      { id: 'u2', role: 'user' as const, content: 'e' }
    ]
    expect(planCompaction(msgs).drop).toEqual([])
  })
})
