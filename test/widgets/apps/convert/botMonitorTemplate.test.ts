// @vitest-environment node
//
// The generated monitor frontends (moved from test/bots/monitorWidgets.test.ts when the
// templates relocated to ~/widgets/apps/convert): the standalone hero/feed pair the Bots
// panel drops on a screen, and the combined template a converted bot widget ships as
// its index.js. All parse-only — render is never called — plus string assertions on the
// host contract (bus topic, state persistence, cleanup, guarded collection read).

import { describe, it, expect } from 'vitest'
import {
  buildBotMonitor,
  combinedMonitorCode,
  monitorConfig,
  sourceSummary,
  type BotMonitorInput
} from '~/widgets/apps/convert/botMonitorTemplate'
import { buildBotMonitor as viaShim } from '~/bots/monitorWidgets'
import type { ProcessorKind } from '~/bots/contract'
import { KINDS, SPECS, assertRenderParses } from './harness'

function inputFor(processor: ProcessorKind): BotMonitorInput {
  return { id: 'bot-123', title: 'My Bot', schedule: '15m', spec: SPECS[processor] }
}

describe('buildBotMonitor', () => {
  it('returns a status card + a signal feed, both runnable widget modules', () => {
    for (const kind of KINDS) {
      const widgets = buildBotMonitor(inputFor(kind))
      expect(widgets.length, kind).toBe(2)
      for (const w of widgets) {
        expect(w.title.length, kind).toBeGreaterThan(0)
        expect(w.code, kind).toContain('export async function render(ctx)')
        assertRenderParses(w.code)
      }
    }
  })

  it('every widget subscribes to the bot\'s bus topic with the bot id baked in', () => {
    for (const kind of KINDS) {
      const widgets = buildBotMonitor(inputFor(kind))
      for (const w of widgets) {
        // The runtime topic is `bot:<id>` (see useAppSignals.ts); the id rides in CFG.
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

  it('wallet bots summarize the source as a short address', () => {
    expect(sourceSummary(SPECS['wallet-activity'].source)).toBe('metamask · 0xabab…abab')
  })

  it('the old import path still works (re-export shim)', () => {
    expect(viaShim).toBe(buildBotMonitor)
  })
})

describe('combinedMonitorCode', () => {
  it('is one runnable render for every processor kind', () => {
    for (const kind of KINDS) {
      const code = combinedMonitorCode(monitorConfig(inputFor(kind)))
      expect(code, kind).toContain('export async function render(ctx)')
      expect((code.match(/export async function render/g) ?? []).length, kind).toBe(1)
      assertRenderParses(code)
    }
  })

  it('subscribes to bot:<id>, persists state and cleans up like the standalone pair', () => {
    const code = combinedMonitorCode(monitorConfig(inputFor('threshold')))
    expect(code).toContain("ctx.on('bot:' + CFG.botId")
    expect(code).toContain('"botId":"bot-123"')
    expect(code).toContain('ctx.onCleanup(off)')
    // hero + feed in one: the processor headline AND the feed row helpers are both present
    expect(code).toContain('function headline(p)')
    expect(code).toContain('function rowFor(p, at)')
  })

  it('hydrates from the signals collection only when the host offers ctx.db.query', () => {
    const code = combinedMonitorCode(monitorConfig(inputFor('threshold')))
    expect(code).toContain("ctx.db && typeof ctx.db.query === 'function'")
    expect(code).toContain("ctx.db.query('signals', { sort: '-at', limit: MAX })")
    // reads the { rows: [{ data: { topic, payload, at } }] } shape, and tolerates a bare array
    expect(code).toContain('Array.isArray(res.rows)')
    expect(code).toContain('rows[i].data')
    // setState is guarded too — an older sandbox without it must not throw
    expect(code).toContain("typeof ctx.setState === 'function'")
    expect(code).not.toMatch(/\bctx\.setState\(\{/)
  })
})
