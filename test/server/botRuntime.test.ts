// @vitest-environment node
//
// The bot executor: fetches source candles, runs the processor, and
// returns state/signals/logs — capturing every failure as an 'error' outcome
// rather than throwing. A fake history fetcher keeps it fully offline.

import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import { executeBot, fetchKeylessHistory } from '~~/server/utils/botRuntime'
import type { Candle } from '~/connections/contract'

const mk = (closes: number[]): Candle[] =>
  closes.map((c, i) => ({ time: i, open: c, high: c, low: c, close: c }))

const thresholdSpec = {
  processor: 'threshold',
  source: { provider: 'binance', symbol: 'BTCUSDT', interval: '1m' },
  params: { op: 'gt', value: 100 },
  signal: { topic: 'alert' }
}

describe('executeBot', () => {
  it('seeds on first run then fires on the rising edge', async () => {
    const below = async () => mk([90])
    const above = async () => mk([110])

    const seed = await executeBot({ spec: thresholdSpec, state: {}, schedule: '15m' }, { now: 1, fetchHistory: below })
    expect(seed.status).toBe('ok')
    expect(seed.signals).toHaveLength(0)
    expect(seed.nextRunMs).toBe(900_000)

    const fire = await executeBot({ spec: thresholdSpec, state: seed.state, schedule: '15m' }, { now: 2, fetchHistory: above })
    expect(fire.status).toBe('ok')
    expect(fire.signals).toHaveLength(1)
    expect(fire.signals[0]).toMatchObject({ topic: 'alert', payload: { observed: 110 } })
  })

  it('returns an error outcome for an invalid spec (no throw)', async () => {
    const out = await executeBot(
      { spec: { processor: 'nope' }, state: {}, schedule: '15m' },
      { now: 1, fetchHistory: async () => [] }
    )
    expect(out.status).toBe('error')
    expect(out.error).toContain('unknown processor')
    expect(out.logs[0]).toMatchObject({ level: 'error' })
  })

  it('captures a data-fetch failure as an error outcome', async () => {
    const out = await executeBot(
      { spec: thresholdSpec, state: {}, schedule: '1h' },
      { now: 1, fetchHistory: async () => { throw new Error('upstream 503') } }
    )
    expect(out.status).toBe('error')
    expect(out.error).toBe('upstream 503')
    expect(out.nextRunMs).toBe(3_600_000)
  })

  it('gives up on a venue that accepts the connection and never answers', async () => {
    // The failure that used to take the whole sweep down with it: a hung fetch has
    // no timeout of its own, so every other due bot in the batch waited behind this
    // one until the Worker invocation was cut short — and then none of them had run.
    const hang = () => new Promise<Candle[]>(() => {})
    const out = await executeBot(
      { spec: thresholdSpec, state: { seen: 1 }, schedule: '15m' },
      { now: 1, fetchHistory: hang, fetchTimeoutMs: 20 }
    )
    expect(out.status).toBe('error')
    expect(out.error).toContain("didn't answer")
    // The prior state survives — a timeout is not a reason to forget what the
    // processor had already seen.
    expect(out.state).toEqual({ seen: 1 })
    expect(out.nextRunMs).toBe(900_000)
  })

  it('does not penalise a fetch that finishes inside the deadline', async () => {
    const slowish = async () => { await new Promise((r) => setTimeout(r, 5)); return mk([90]) }
    const out = await executeBot(
      { spec: thresholdSpec, state: {}, schedule: '15m' },
      { now: 1, fetchHistory: slowish, fetchTimeoutMs: 500 }
    )
    expect(out.status).toBe('ok')
  })

  it('nextRunMs is null for an unparseable schedule', async () => {
    const out = await executeBot(
      { spec: thresholdSpec, state: {}, schedule: 'whenever' },
      { now: 1, fetchHistory: async () => mk([90]) }
    )
    expect(out.nextRunMs).toBeNull()
  })

  it('the default fetcher rejects a non-keyless provider', async () => {
    const out = await executeBot(
      { spec: { ...thresholdSpec, source: { provider: 'nope', symbol: 'X', interval: '1m' } }, state: {}, schedule: '15m' },
      { now: 1 }
    )
    expect(out.status).toBe('error')
    expect(out.error).toContain('not available for bots')
  })
})

const accountSpec = {
  processor: 'new-trade',
  source: { provider: 'oanda', connectionId: 'conn-1' },
  params: {},
  signal: { topic: 'trade' }
}
const trade = (id: string) => ({ id, instrument: 'EUR_USD', units: 100, price: 1.1, openTime: 't', unrealizedPL: 0 })

describe('executeBot — account (Tier 2)', () => {
  it('seeds then fires when the injected fetcher reports a new trade', async () => {
    const seed = await executeBot(
      { spec: accountSpec, state: {}, schedule: '15m' },
      { now: 1, fetchAccount: async () => [trade('t1')] }
    )
    expect(seed.status).toBe('ok')
    expect(seed.signals).toHaveLength(0)

    const fired = await executeBot(
      { spec: accountSpec, state: seed.state, schedule: '15m' },
      { now: 2, fetchAccount: async () => [trade('t1'), trade('t2')] }
    )
    expect(fired.signals).toHaveLength(1)
    expect(fired.signals[0]).toMatchObject({ topic: 'trade', payload: { tradeId: 't2' } })
  })

  it('errors when no account fetcher is provided', async () => {
    const out = await executeBot({ spec: accountSpec, state: {}, schedule: '15m' }, { now: 1 })
    expect(out.status).toBe('error')
    expect(out.error).toContain('cloud broker')
  })

  it('captures an account-fetch failure as an error outcome', async () => {
    const out = await executeBot(
      { spec: accountSpec, state: {}, schedule: '15m' },
      { now: 1, fetchAccount: async () => { throw new Error('OANDA 401') } }
    )
    expect(out.status).toBe('error')
    expect(out.error).toBe('OANDA 401')
  })
})

describe('fetchKeylessHistory', () => {
  it('throws for an unknown provider', async () => {
    await expect(fetchKeylessHistory({ provider: 'nope', symbol: 'X', interval: '1m' })).rejects.toThrow(/not available/)
  })
})

describe('no dynamic code execution in the executor', () => {
  const stripComments = (s: string): string =>
    s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')

  it('botRuntime contains no eval()/new Function()', () => {
    const src = stripComments(readFileSync('server/utils/botRuntime.ts', 'utf8'))
    expect(src).not.toMatch(/\beval\s*\(/)
    expect(src).not.toMatch(/new\s+Function/)
  })
})

describe('executeBot — wallet (keyless public address)', () => {
  const walletSpec = {
    processor: 'wallet-balance',
    source: { provider: 'metamask', address: '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045', chain: 'ethereum' },
    params: { pct: 10 },
    signal: { topic: 'wallet' }
  }
  const snapshot = (nav: number) => async () => ({
    address: '0xd8da6bf26964af9d7eed9e03e53415d37aa96045',
    nav,
    balance: nav,
    positionCount: 1,
    txs: []
  })

  it('fetches the snapshot via the injected wallet fetcher and fires on a big move', async () => {
    const seed = await executeBot(
      { spec: walletSpec, state: {}, schedule: '15m' },
      { now: 1, fetchWallet: snapshot(1000) }
    )
    expect(seed.status).toBe('ok')
    expect(seed.signals).toHaveLength(0)

    const fired = await executeBot(
      { spec: walletSpec, state: seed.state, schedule: '15m' },
      { now: 2, fetchWallet: snapshot(1500) }
    )
    expect(fired.status).toBe('ok')
    expect(fired.signals).toHaveLength(1)
    expect(fired.signals[0]!.payload).toMatchObject({ nav: 1500, baseline: 1000 })
  })

  it('captures a wallet fetch failure as an error outcome', async () => {
    const out = await executeBot(
      { spec: walletSpec, state: {}, schedule: '15m' },
      { now: 1, fetchWallet: async () => { throw new Error('chain unreachable') } }
    )
    expect(out.status).toBe('error')
    expect(out.error).toBe('chain unreachable')
  })
})
