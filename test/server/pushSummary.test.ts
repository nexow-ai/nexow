// @vitest-environment node
//
// summarizeSignalsForPush turns arbitrary processor output into one lock-screen
// line. The inputs are untrusted (a bot's payload is whatever its spec emitted)
// and the output is rendered somewhere the user can't scroll, so the interesting
// cases are all about what it REFUSES to put there.
import { describe, it, expect, vi } from 'vitest'

// botRunner pulls in connectionSink, which imports `pg` — its CJS/ESM interop blows up
// under vitest and nothing here connects to a database.
vi.mock('pg', () => ({ Client: class {}, default: { Client: class {} } }))

const { summarizeSignalsForPush } = await import('~~/server/utils/botRunner')

describe('summarizeSignalsForPush', () => {
  it('renders the topic with a couple of scalar fields', () => {
    expect(summarizeSignalsForPush([
      { topic: 'price.cross', payload: { symbol: 'BTCUSD', price: 68000 } }
    ])).toBe('price.cross — symbol: BTCUSD, price: 68000')
  })

  it('falls back to the topic alone when nothing is scalar', () => {
    expect(summarizeSignalsForPush([
      { topic: 'rebalance', payload: { legs: [1, 2, 3], meta: { a: 1 } } }
    ])).toBe('rebalance')
  })

  it('stops at three fields so one signal cannot fill the banner', () => {
    const out = summarizeSignalsForPush([
      { topic: 't', payload: { a: 1, b: 2, c: 3, d: 4, e: 5 } }
    ])
    expect(out).toBe('t — a: 1, b: 2, c: 3')
    expect(out).not.toContain('d:')
  })

  it('counts the rest rather than listing them', () => {
    // A processor emitting twenty rows should light the phone up once; the inbox
    // holds the detail.
    expect(summarizeSignalsForPush([
      { topic: 'first', payload: { x: 1 } },
      { topic: 'second', payload: {} },
      { topic: 'third', payload: {} }
    ])).toBe('first — x: 1 (+2 more)')
  })

  it('returns empty for no signals', () => {
    expect(summarizeSignalsForPush([])).toBe('')
  })

  it('keeps booleans, which are meaningful state', () => {
    expect(summarizeSignalsForPush([
      { topic: 'guard', payload: { breached: true } }
    ])).toBe('guard — breached: true')
  })
})
