// @vitest-environment node
//
// Pure-logic coverage for the bot contract: spec validation, each
// processor's edge-triggered firing, the schedule parser, and a static guard that
// the executor path contains no eval()/new Function() (the whole reason Tier 1 is
// declarative rather than arbitrary code).

import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import {
  validateSpec,
  runProcessor,
  scheduleToMs,
  defaultDeliveryFor,
  normalizeDbSink,
  normalizeDeliveries,
  parseSinkTable,
  sinkTableDdl,
  DELIVERIES,
  PROCESSORS,
  MAX_SOURCE_LIMIT,
  SINK_COLUMNS,
  type BotSpec
} from '~/bots/contract'
import type { Candle } from '~/connections/contract'

/** Build flat OHLC candles from a list of closes. */
const mk = (closes: number[]): Candle[] =>
  closes.map((c, i) => ({ time: i, open: c, high: c, low: c, close: c }))

const baseSource = { provider: 'binance', symbol: 'BTCUSDT', interval: '1m' }

// validateSpec returns { ok, spec }, so unwrap for the run tests.
const okSpec = (processor: string, params: Record<string, unknown>): BotSpec => {
  const r = validateSpec({ processor, source: baseSource, params, signal: { topic: 'alert' } })
  if (!r.ok) throw new Error(r.error)
  return r.spec
}

describe('validateSpec', () => {
  it('accepts a well-formed threshold spec', () => {
    const r = validateSpec({ processor: 'threshold', source: baseSource, params: { op: 'gt', value: 100 }, signal: { topic: 'alert' } })
    expect(r.ok).toBe(true)
  })

  it('rejects an unknown processor', () => {
    const r = validateSpec({ processor: 'nope', source: baseSource, params: {}, signal: { topic: 'a' } })
    expect(r).toEqual({ ok: false, error: expect.stringContaining("unknown processor") })
  })

  it.each([
    ['missing provider', { ...baseSource, provider: '' }],
    ['missing symbol', { ...baseSource, symbol: '' }],
    ['missing interval', { ...baseSource, interval: '' }]
  ])('rejects source with %s', (_label, source) => {
    const r = validateSpec({ processor: 'digest', source, params: {}, signal: { topic: 'a' } })
    expect(r.ok).toBe(false)
  })

  it('rejects an over-cap source.limit', () => {
    const r = validateSpec({ processor: 'digest', source: { ...baseSource, limit: MAX_SOURCE_LIMIT + 1 }, params: {}, signal: { topic: 'a' } })
    expect(r.ok).toBe(false)
  })

  it('rejects a missing signal topic', () => {
    const r = validateSpec({ processor: 'digest', source: baseSource, params: {}, signal: {} })
    expect(r.ok).toBe(false)
  })

  it('surfaces processor param errors', () => {
    const r = validateSpec({ processor: 'threshold', source: baseSource, params: { op: 'xx', value: 1 }, signal: { topic: 'a' } })
    expect(r).toEqual({ ok: false, error: expect.stringContaining('params:') })
  })

  it('trims and normalizes the returned spec', () => {
    const r = validateSpec({ processor: 'digest', source: { provider: ' binance ', symbol: ' BTC ', interval: ' 1m ' }, params: {}, signal: { topic: ' alert ' } })
    expect(r.ok && r.spec.source).toMatchObject({ provider: 'binance', symbol: 'BTC', interval: '1m' })
    expect(r.ok && r.spec.signal.topic).toBe('alert')
  })
})

describe('threshold processor (edge-triggered)', () => {
  const s = okSpec('threshold', { op: 'gt', value: 100 })

  it('seeds on the first run without firing', () => {
    const out = runProcessor(s, mk([90]), {}, 1)
    expect(out.signals).toHaveLength(0)
    expect(out.state.matched).toBe(false)
  })

  it('fires only on the rising edge, then stays quiet while above', () => {
    let state = runProcessor(s, mk([90]), {}, 1).state // seed
    const cross = runProcessor(s, mk([110]), state, 2)
    expect(cross.signals).toHaveLength(1)
    expect(cross.signals[0]).toMatchObject({ topic: 'alert', payload: { observed: 110, op: 'gt', value: 100 } })
    state = cross.state
    const stillAbove = runProcessor(s, mk([120]), state, 3)
    expect(stillAbove.signals).toHaveLength(0)
  })

  it('re-arms after dropping below and fires again', () => {
    let state = runProcessor(s, mk([110]), { matched: false }, 1).state // start matched
    expect(state.matched).toBe(true)
    state = runProcessor(s, mk([90]), state, 2).state // drop below
    expect(state.matched).toBe(false)
    const again = runProcessor(s, mk([130]), state, 3)
    expect(again.signals).toHaveLength(1)
  })
})

describe('change processor', () => {
  const s = okSpec('change', { lookback: 1, pct: 5, direction: 'up' })

  it('fires when the up-move exceeds the pct threshold', () => {
    const seed = runProcessor(s, mk([100, 100]), {}, 1)
    expect(seed.signals).toHaveLength(0)
    const move = runProcessor(s, mk([100, 110]), seed.state, 2)
    expect(move.signals).toHaveLength(1)
    expect(move.signals[0]!.payload).toMatchObject({ changePct: 10, from: 100, to: 110 })
  })

  it('does not fire for a move below the threshold', () => {
    const seed = runProcessor(s, mk([100, 100]), {}, 1)
    const small = runProcessor(s, mk([100, 102]), seed.state, 2)
    expect(small.signals).toHaveLength(0)
  })
})

describe('crossover processor', () => {
  const s = okSpec('crossover', { fast: 2, slow: 3 })

  it('fires a bullish cross when fast SMA rises through slow SMA', () => {
    const seed = runProcessor(s, mk([3, 2, 1]), {}, 1) // fast<slow → sign -1, seeded
    expect(seed.signals).toHaveLength(0)
    expect(seed.state.sign).toBe(-1)
    const cross = runProcessor(s, mk([3, 2, 1, 2, 3]), seed.state, 2) // fast>slow → sign +1
    expect(cross.signals).toHaveLength(1)
    expect(cross.signals[0]!.payload).toMatchObject({ cross: 'bullish', fast: 2, slow: 3 })
  })
})

describe('digest processor', () => {
  it('always emits a snapshot signal', () => {
    const s = okSpec('digest', {})
    const out = runProcessor(s, mk([10, 20, 15]), {}, 1)
    expect(out.signals).toHaveLength(1)
    expect(out.signals[0]!.payload).toMatchObject({ close: 15, high: 20, low: 10, changePct: 50, candles: 3 })
  })
})

describe('scheduleToMs', () => {
  it.each([
    ['1m', 60_000],
    ['15m', 900_000],
    ['1h', 3_600_000],
    ['4h', 14_400_000],
    ['1d', 86_400_000]
  ])('parses %s', (input, ms) => {
    expect(scheduleToMs(input)).toBe(ms)
  })

  it.each(['', 'x', '0m', '5s', '1', 'm'])('rejects %s', (input) => {
    expect(scheduleToMs(input)).toBeNull()
  })
})

/** Strip block + line comments so the eval guard checks real code, not prose that
 *  merely mentions eval (this module's own header does). Leaves `://` intact. */
const stripComments = (s: string): string =>
  s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')

describe('account specs (new-trade)', () => {
  const accSpec = (extra: Record<string, unknown> = {}) =>
    validateSpec({ processor: 'new-trade', source: { provider: 'oanda', connectionId: 'conn-1', ...extra }, params: {}, signal: { topic: 'trade' } })

  it('accepts an account spec with a cloud provider + connectionId', () => {
    const r = accSpec()
    expect(r.ok).toBe(true)
    expect(r.ok && r.spec.source).toMatchObject({ provider: 'oanda', connectionId: 'conn-1' })
  })

  it('rejects an account spec without a connectionId', () => {
    const r = validateSpec({ processor: 'new-trade', source: { provider: 'oanda' }, params: {}, signal: { topic: 'trade' } })
    expect(r).toEqual({ ok: false, error: expect.stringContaining('connectionId is required') })
  })

  it('rejects a non-cloud provider for an account processor', () => {
    const r = validateSpec({ processor: 'new-trade', source: { provider: 'binance', connectionId: 'x' }, params: {}, signal: { topic: 'trade' } })
    expect(r).toEqual({ ok: false, error: expect.stringContaining("can't be watched in the cloud") })
  })

  it('seeds on first run then fires once per newly-opened trade', () => {
    const r = accSpec()
    if (!r.ok) throw new Error(r.error)
    const trades = (ids: string[]) => ids.map((id) => ({ id, instrument: 'EUR_USD', units: 100, price: 1.1, openTime: 't', unrealizedPL: 0 }))

    const seed = runProcessor(r.spec, [], {}, 1, trades(['t1']))
    expect(seed.signals).toHaveLength(0)
    expect(seed.state.knownTradeIds).toEqual(['t1'])

    const opened = runProcessor(r.spec, [], seed.state, 2, trades(['t1', 't2', 't3']))
    expect(opened.signals).toHaveLength(2)
    expect(opened.signals.map((s) => s.payload.tradeId).sort()).toEqual(['t2', 't3'])

    const quiet = runProcessor(r.spec, [], opened.state, 3, trades(['t1', 't2', 't3']))
    expect(quiet.signals).toHaveLength(0)
  })
})

describe('defaultDeliveryFor', () => {
  it('routes condition processors to the alert inbox and digests to widgets', () => {
    expect(defaultDeliveryFor('threshold')).toBe('notify')
    expect(defaultDeliveryFor('change')).toBe('notify')
    expect(defaultDeliveryFor('crossover')).toBe('notify')
    expect(defaultDeliveryFor('digest')).toBe('bus')
  })
})

describe('database delivery', () => {
  it('offers db as a delivery target and normalizes it like the others', () => {
    expect(DELIVERIES).toContain('db')
    expect(normalizeDeliveries(['db', 'notify'])).toEqual(['notify', 'db']) // canonical order
    expect(normalizeDeliveries('db')).toEqual(['db'])
  })

  it('is never a default — a bot only writes to a database when asked to', () => {
    for (const kind of Object.keys(PROCESSORS)) {
      expect(defaultDeliveryFor(kind as keyof typeof PROCESSORS)).not.toBe('db')
    }
  })
})

describe('parseSinkTable', () => {
  it('accepts a bare or singly-qualified identifier', () => {
    expect(parseSinkTable('bot_signals')).toEqual(['bot_signals'])
    expect(parseSinkTable('analytics.bot_signals')).toEqual(['analytics', 'bot_signals'])
    expect(parseSinkTable('  sig  ')).toEqual(['sig'])
  })

  it('rejects anything that is not a plain identifier — this is the only guard between bot config and SQL', () => {
    for (const bad of [
      'bot signals',
      'bot_signals; drop table users',
      "bot_signals') , ('",
      '"quoted"',
      '`quoted`',
      'a.b.c',
      '.leading',
      'trailing.',
      '1numeric',
      'sig--comment',
      '',
      '   ',
      'x'.repeat(64),
      42,
      null,
      { table: 'sig' }
    ]) {
      expect(parseSinkTable(bad as unknown), String(bad)).toBeNull()
    }
  })
})

describe('normalizeDbSink', () => {
  it('keeps a complete, well-formed sink', () => {
    expect(normalizeDbSink({ connectionId: 'c1', table: 'public.sig' })).toEqual({ connectionId: 'c1', table: 'public.sig' })
  })

  it('drops anything incomplete or malformed rather than half-configuring a write', () => {
    expect(normalizeDbSink(null)).toBeNull()
    expect(normalizeDbSink({})).toBeNull()
    expect(normalizeDbSink({ connectionId: 'c1' })).toBeNull()
    expect(normalizeDbSink({ table: 'sig' })).toBeNull()
    expect(normalizeDbSink({ connectionId: '  ', table: 'sig' })).toBeNull()
    expect(normalizeDbSink({ connectionId: 'c1', table: 'sig; drop table t' })).toBeNull()
    expect(normalizeDbSink([{ connectionId: 'c1', table: 'sig' }])).toBeNull()
  })
})

describe('sinkTableDdl', () => {
  it('names every column the sink writes, per dialect', () => {
    const pg = sinkTableDdl('postgres', 'sig')
    const ch = sinkTableDdl('clickhouse', 'sig')
    for (const col of SINK_COLUMNS) {
      expect(pg).toContain(col)
      expect(ch).toContain(col)
    }
    expect(pg).toContain('jsonb')
    expect(ch).toContain('MergeTree')
  })

  it('falls back to a placeholder name rather than echoing an invalid one', () => {
    expect(sinkTableDdl('postgres', 'sig; drop table t')).toContain('bot_signals')
    expect(sinkTableDdl('postgres', 'sig; drop table t')).not.toContain('drop table')
  })
})

describe('no dynamic code execution', () => {
  it('the contract module contains no eval()/new Function()', () => {
    const src = stripComments(readFileSync('app/bots/contract.ts', 'utf8'))
    expect(src).not.toMatch(/\beval\s*\(/)
    expect(src).not.toMatch(/new\s+Function/)
  })

  it('every processor kind has a def and validate/run', () => {
    for (const [kind, def] of Object.entries(PROCESSORS)) {
      expect(def.kind).toBe(kind)
      expect(typeof def.validate).toBe('function')
      expect(typeof def.run).toBe('function')
    }
  })
})
