// @vitest-environment node
//
// Pure-logic coverage for the processor library (`@nexow/processors`,
// app/widgets/apps/processors.ts) and the bot config that still lives in
// app/bots/contract.ts: spec validation, each processor's edge-triggered firing,
// the delivery/sink/webhook normalizers, the schedule parser, and a static guard
// that the executor path contains no eval()/new Function() (the whole reason the
// processors are declarative rather than arbitrary code).

import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import {
  validateSpec,
  runProcessor,
  rsiValue,
  PROCESSORS,
  MAX_SOURCE_LIMIT,
  type BotSpec
} from '~/widgets/apps/processors'
import {
  scheduleToMs,
  defaultDeliveryFor,
  normalizeDbSink,
  normalizeDeliveries,
  normalizeWebhookSink,
  parseSinkTable,
  parseWebhookUrl,
  sinkTableDdl,
  DELIVERIES,
  SINK_COLUMNS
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

describe('rsi processor (edge-triggered)', () => {
  // period 2 keeps windows small: two straight drops → RSI 0, two gains → RSI 100.
  const s = okSpec('rsi', { period: 2, level: 30, direction: 'below' })

  it('computes Cutler RSI from the close window', () => {
    expect(rsiValue(mk([1, 2, 3]), 2)).toBe(100) // all gains
    expect(rsiValue(mk([3, 2, 1]), 2)).toBe(0) // all losses
    expect(rsiValue(mk([1, 2, 1]), 2)).toBe(50) // equal gain and loss
    expect(rsiValue(mk([1, 2]), 2)).toBeNull() // too few candles
    expect(rsiValue(mk([5, 5, 5]), 2)).toBe(50) // flat
  })

  it('seeds without firing, then fires on the edge into the oversold zone', () => {
    const seed = runProcessor(s, mk([1, 2, 3]), {}, 1) // RSI 100 — not oversold
    expect(seed.signals).toHaveLength(0)
    expect(seed.state.matched).toBe(false)
    const drop = runProcessor(s, mk([3, 2, 1]), seed.state, 2) // RSI 0 — oversold
    expect(drop.signals).toHaveLength(1)
    expect(drop.signals[0]!.payload).toMatchObject({ rsi: 0, level: 30, direction: 'below' })
    const still = runProcessor(s, mk([4, 3, 2]), drop.state, 3) // still oversold — no re-alert
    expect(still.signals).toHaveLength(0)
  })

  it('above-direction watches the overbought side', () => {
    const hot = okSpec('rsi', { period: 2, level: 70, direction: 'above' })
    const seed = runProcessor(hot, mk([3, 2, 1]), {}, 1)
    const pump = runProcessor(hot, mk([1, 2, 3]), seed.state, 2)
    expect(pump.signals).toHaveLength(1)
  })

  it('validates its params', () => {
    expect(validateSpec({ processor: 'rsi', source: baseSource, params: { level: 250 }, signal: { topic: 'a' } }).ok).toBe(false)
    expect(validateSpec({ processor: 'rsi', source: baseSource, params: { level: 30, period: 1 }, signal: { topic: 'a' } }).ok).toBe(false)
    expect(validateSpec({ processor: 'rsi', source: baseSource, params: { level: 30, direction: 'sideways' }, signal: { topic: 'a' } }).ok).toBe(false)
  })
})

describe('volume-spike processor (edge-triggered)', () => {
  const s = okSpec('volume-spike', { lookback: 2, factor: 3 })
  const withVol = (closes: number[], vols: Array<number | undefined>): Candle[] =>
    closes.map((c, i) => ({ time: i, open: c, high: c, low: c, close: c, volume: vols[i] }))

  it('seeds quietly, fires when the last candle trades factor× the average', () => {
    const seed = runProcessor(s, withVol([1, 1, 1], [10, 10, 10]), {}, 1)
    expect(seed.signals).toHaveLength(0)
    const spike = runProcessor(s, withVol([1, 1, 1], [10, 10, 40]), seed.state, 2)
    expect(spike.signals).toHaveLength(1)
    expect(spike.signals[0]!.payload).toMatchObject({ volume: 40, avgVolume: 10, ratio: 4, factor: 3 })
    const calm = runProcessor(s, withVol([1, 1, 1], [10, 10, 50]), spike.state, 3)
    expect(calm.signals).toHaveLength(0) // still spiking — no re-alert
  })

  it('reports missing volume instead of firing', () => {
    const out = runProcessor(s, withVol([1, 1, 1], [10, 10, undefined]), {}, 1)
    expect(out.signals).toHaveLength(0)
    expect(out.logs[0]).toContain('no volume')
  })

  it('validates its params', () => {
    expect(validateSpec({ processor: 'volume-spike', source: baseSource, params: { lookback: 2, factor: 1 }, signal: { topic: 'a' } }).ok).toBe(false)
    expect(validateSpec({ processor: 'volume-spike', source: baseSource, params: { factor: 3 }, signal: { topic: 'a' } }).ok).toBe(false)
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
  it('the processor library and the bot contract contain no eval()/new Function()', () => {
    for (const file of ['app/widgets/apps/processors.ts', 'app/bots/contract.ts']) {
      const src = stripComments(readFileSync(file, 'utf8'))
      expect(src, file).not.toMatch(/\beval\s*\(/)
      expect(src, file).not.toMatch(/new\s+Function/)
    }
  })

  it('every processor kind has a def and validate/run', () => {
    for (const [kind, def] of Object.entries(PROCESSORS)) {
      expect(def.kind).toBe(kind)
      expect(typeof def.validate).toBe('function')
      expect(typeof def.run).toBe('function')
    }
  })
})

describe('webhook delivery', () => {
  it('offers webhook as a delivery target and normalizes it like the others', () => {
    expect(DELIVERIES).toContain('webhook')
    expect(normalizeDeliveries(['webhook', 'notify'])).toEqual(['notify', 'webhook'])
    for (const kind of Object.keys(PROCESSORS)) {
      expect(defaultDeliveryFor(kind as keyof typeof PROCESSORS)).not.toBe('webhook')
    }
  })
})

describe('parseWebhookUrl', () => {
  it('accepts a public https URL', () => {
    expect(parseWebhookUrl('https://discord.com/api/webhooks/1/abc')).toBe('https://discord.com/api/webhooks/1/abc')
    expect(parseWebhookUrl('  https://hooks.slack.com/services/T/B/x  ')).toBe('https://hooks.slack.com/services/T/B/x')
  })

  it('rejects anything that could reach infrastructure or is not https', () => {
    for (const bad of [
      'http://example.com/hook',
      'ftp://example.com',
      'https://localhost/hook',
      'https://127.0.0.1/hook',
      'https://10.0.0.5/hook',
      'https://192.168.1.1/hook',
      'https://172.16.0.1/hook',
      'https://169.254.169.254/latest/meta-data',
      'https://[::1]/hook',
      'https://internal.service.local/hook',
      'https://user:pass@example.com/hook',
      'not a url',
      '',
      'https://' + 'a'.repeat(2050) + '.com',
      42,
      null
    ]) {
      expect(parseWebhookUrl(bad as unknown), String(bad)).toBeNull()
    }
  })
})

describe('normalizeWebhookSink', () => {
  it('normalizes a valid stored sink and rejects junk', () => {
    expect(normalizeWebhookSink({ url: 'https://example.com/hook' })).toEqual({ url: 'https://example.com/hook' })
    expect(normalizeWebhookSink({ url: 'http://example.com' })).toBeNull()
    expect(normalizeWebhookSink({})).toBeNull()
    expect(normalizeWebhookSink(null)).toBeNull()
    expect(normalizeWebhookSink(['https://example.com'])).toBeNull()
  })
})

// ── wallet processors (keyless public-address watchers) ──────────────────────

const EVM_ADDR = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045'
const SOL_ADDR = '5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9'

const walletSpec = (processor: string, params: Record<string, unknown> = {}, source: Record<string, unknown> = {}): BotSpec => {
  const r = validateSpec({
    processor,
    source: { provider: 'metamask', address: EVM_ADDR, chain: 'ethereum', ...source },
    params,
    signal: { topic: 'wallet' }
  })
  if (!r.ok) throw new Error(r.error)
  return r.spec
}

const snap = (nav: number, txIds: string[] = []) => ({
  address: EVM_ADDR.toLowerCase(),
  nav,
  balance: nav,
  positionCount: 1,
  txs: txIds.map((id) => ({ id, text: `tx ${id}`, time: 100 }))
})

describe('validateSpec — wallet sources', () => {
  it('normalizes an EVM wallet spec (lowercased address, chain kept)', () => {
    const r = validateSpec({
      processor: 'wallet-balance',
      source: { provider: 'metamask', address: EVM_ADDR, chain: 'base' },
      params: { pct: 5 },
      signal: { topic: 'w' }
    })
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.spec.source).toEqual({ provider: 'metamask', address: EVM_ADDR.toLowerCase(), chain: 'base' })
  })

  it('accepts a base58 phantom address (case preserved) for wallet-balance', () => {
    const r = validateSpec({
      processor: 'wallet-balance',
      source: { provider: 'phantom', address: SOL_ADDR },
      params: { pct: 10 },
      signal: { topic: 'w' }
    })
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.spec.source.address).toBe(SOL_ADDR)
  })

  it('rejects phantom for wallet-activity (no keyless tx feed)', () => {
    const r = validateSpec({
      processor: 'wallet-activity',
      source: { provider: 'phantom', address: SOL_ADDR },
      params: {},
      signal: { topic: 'w' }
    })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toMatch(/EVM wallets only/)
  })

  it('rejects bad addresses, non-wallet venues, and junk chains', () => {
    const bad = (source: Record<string, unknown>, params: Record<string, unknown> = { pct: 5 }) =>
      validateSpec({ processor: 'wallet-balance', source, params, signal: { topic: 'w' } })
    expect(bad({ provider: 'metamask', address: 'nope' }).ok).toBe(false)
    expect(bad({ provider: 'metamask' }).ok).toBe(false)
    expect(bad({ provider: 'binance', address: EVM_ADDR }).ok).toBe(false)
    expect(bad({ provider: 'metamask', address: EVM_ADDR, chain: 'not a chain!!' }).ok).toBe(false)
    expect(bad({ provider: 'phantom', address: EVM_ADDR }).ok).toBe(false)
  })
})

describe('wallet-activity processor', () => {
  it('seeds on the first run, then fires once per NEW transaction', () => {
    const spec = walletSpec('wallet-activity')
    const seed = runProcessor(spec, [], {}, 1, undefined, snap(100, ['a', 'b']))
    expect(seed.signals).toHaveLength(0)
    expect(seed.state.knownTxIds).toEqual(['a', 'b'])

    const fire = runProcessor(spec, [], seed.state, 2, undefined, snap(100, ['c', 'a', 'b']))
    expect(fire.signals).toHaveLength(1)
    expect(fire.signals[0]!.payload).toMatchObject({ txId: 'c', text: 'tx c', address: EVM_ADDR.toLowerCase() })

    const quiet = runProcessor(spec, [], fire.state, 3, undefined, snap(100, ['c', 'a', 'b']))
    expect(quiet.signals).toHaveLength(0)
  })
})

describe('wallet-balance processor (baseline-reset)', () => {
  it('seeds a baseline, fires on a ±pct move, and re-anchors', () => {
    const spec = walletSpec('wallet-balance', { pct: 10 })
    const seed = runProcessor(spec, [], {}, 1, undefined, snap(1000))
    expect(seed.signals).toHaveLength(0)
    expect(seed.state.baselineNav).toBe(1000)

    const small = runProcessor(spec, [], seed.state, 2, undefined, snap(1050))
    expect(small.signals).toHaveLength(0)
    expect(small.state.baselineNav).toBe(1000)

    const fire = runProcessor(spec, [], small.state, 3, undefined, snap(1200))
    expect(fire.signals).toHaveLength(1)
    expect(fire.signals[0]!.payload).toMatchObject({ nav: 1200, baseline: 1000, changePct: 20 })
    expect(fire.state.baselineNav).toBe(1200)

    const down = runProcessor(spec, [], fire.state, 4, undefined, snap(1000))
    expect(down.signals).toHaveLength(1)
    expect(down.signals[0]!.payload).toMatchObject({ changePct: Number((-200 / 12).toFixed(4)) })
  })

  it('re-seeds silently when the wallet reads empty (baseline 0)', () => {
    const spec = walletSpec('wallet-balance', { pct: 10 })
    const zero = runProcessor(spec, [], {}, 1, undefined, snap(0))
    expect(zero.signals).toHaveLength(0)
    const back = runProcessor(spec, [], zero.state, 2, undefined, snap(500))
    expect(back.signals).toHaveLength(0)
    expect(back.state.baselineNav).toBe(500)
  })
})
