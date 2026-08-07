// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { buildBotMonitor, type BotMonitorInput } from '~/bots/monitorWidgets'
import type { BotSpec, ProcessorKind } from '~/bots/contract'

/** Parse (without executing) a generated `export async function render(ctx)`
 *  module so a syntax slip in the template — stray backtick, bad interpolation —
 *  fails the test. `new Function` compiles the body; it never calls render. */
function assertParses(code: string) {
  const src = code.replace('export async function render', 'async function render')
  expect(() => new Function(src + '\nreturn render;')).not.toThrow()
  const render = new Function(src + '\nreturn render;')()
  expect(typeof render).toBe('function')
}

function inputFor(processor: ProcessorKind, extra: Partial<BotSpec> = {}): BotMonitorInput {
  const base: Record<ProcessorKind, BotSpec> = {
    threshold: { processor: 'threshold', source: { provider: 'binance', symbol: 'ETHUSDT', interval: '15m' }, params: { field: 'close', op: 'gt', value: 4000 }, signal: { topic: 'eth-level' } },
    change: { processor: 'change', source: { provider: 'binance', symbol: 'BTCUSDT', interval: '5m' }, params: { lookback: 12, pct: 5, direction: 'down' }, signal: { topic: 'btc-drop' } },
    crossover: { processor: 'crossover', source: { provider: 'binance', symbol: 'BTCUSDT', interval: '1h' }, params: { fast: 9, slow: 21 }, signal: { topic: 'btc-cross' } },
    digest: { processor: 'digest', source: { provider: 'binance', symbol: 'BTCUSDT', interval: '15m', limit: 24 }, params: {}, signal: { topic: 'btc-digest' } },
    'new-trade': { processor: 'new-trade', source: { provider: 'oanda', connectionId: 'conn-1' }, params: {}, signal: { topic: 'new-trade' } },
    rsi: { processor: 'rsi', source: { provider: 'binance', symbol: 'BTCUSDT', interval: '1h' }, params: { period: 14, level: 30, direction: 'below' }, signal: { topic: 'btc-rsi' } },
    'volume-spike': { processor: 'volume-spike', source: { provider: 'binance', symbol: 'BTCUSDT', interval: '5m' }, params: { lookback: 24, factor: 3 }, signal: { topic: 'btc-volume' } },
    'wallet-activity': { processor: 'wallet-activity', source: { provider: 'metamask' }, params: {}, signal: { topic: 'wallet-tx' } },
    'wallet-balance': { processor: 'wallet-balance', source: { provider: 'metamask' }, params: { pct: 5 }, signal: { topic: 'wallet-nav' } }
  }
  return { id: 'bot-123', title: 'My Bot', schedule: '15m', spec: { ...base[processor], ...extra } }
}

// Every processor kind, so a newly-added one cannot ship without a monitor: the
// `Record<ProcessorKind, BotSpec>` above stops compiling until it has a fixture,
// and this list then puts it through the same runnable-module assertions.
const KINDS: ProcessorKind[] = [
  'threshold', 'change', 'crossover', 'rsi', 'volume-spike',
  'digest', 'new-trade', 'wallet-activity', 'wallet-balance'
]

describe('buildBotMonitor', () => {
  it('returns a status card + a signal feed, both runnable widget modules', () => {
    for (const kind of KINDS) {
      const widgets = buildBotMonitor(inputFor(kind))
      expect(widgets.length, kind).toBe(2)
      for (const w of widgets) {
        expect(w.title.length, kind).toBeGreaterThan(0)
        expect(w.code, kind).toContain('export async function render(ctx)')
        assertParses(w.code)
      }
    }
  })

  it('every widget subscribes to the bot\'s bus topic with the bot id baked in', () => {
    for (const kind of KINDS) {
      const widgets = buildBotMonitor(inputFor(kind))
      for (const w of widgets) {
        // The runtime topic is `bot:<id>` (see useBotSignals.ts); the id rides in CFG.
        expect(w.code).toContain("ctx.on('bot:' + CFG.botId")
        expect(w.code).toContain('"botId":"bot-123"')
        // Persist + cleanup so the widget survives reloads and unmounts cleanly.
        expect(w.code).toContain('ctx.setState')
        expect(w.code).toContain('ctx.onCleanup(off)')
      }
    }
  })

  it('the status card is tailored to each processor kind', () => {
    const headline = (kind: ProcessorKind) => buildBotMonitor(inputFor(kind))[0]!.code
    expect(headline('digest')).toContain('p.close')
    expect(headline('threshold')).toContain('p.observed')
    expect(headline('change')).toContain('p.from')
    expect(headline('crossover')).toContain('p.cross')
    expect(headline('new-trade')).toContain('p.instrument')
  })

  it('bakes the bot title, source summary and schedule into the config', () => {
    const [hero] = buildBotMonitor(inputFor('digest'))
    expect(hero!.code).toContain('"title":"My Bot"')
    expect(hero!.code).toContain('"schedule":"15m"')
    // sourceSummary renders "provider · symbol · interval" for candle bots.
    expect(hero!.code).toContain('binance · BTCUSDT · 15m')
    expect(hero!.title).toBe('My Bot monitor')
  })

  it('falls back to a safe title when the bot has none', () => {
    const widgets = buildBotMonitor({ ...inputFor('digest'), title: '   ' })
    expect(widgets[0]!.code).toContain('"title":"Bot"')
    expect(widgets[0]!.title).toBe('Bot monitor')
  })

  it('account bots summarize the source as an account (no symbol)', () => {
    const [hero] = buildBotMonitor(inputFor('new-trade'))
    expect(hero!.code).toContain('oanda · account')
  })
})
