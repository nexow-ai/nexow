// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { detectWidgetShareMode, screenSlug } from '~/utils/share/sharedScreens'
import { parseSharedWidgetMeta } from '~/types/sharedScreens'

const requiresKey = (id: string) => ({ oanda: true, binance: false, kraken: false } as Record<string, boolean>)[id]

describe('detectWidgetShareMode', () => {
  it('classifies a keyed venue as snapshot', () => {
    const code = `const c = await ctx.data.history({ provider: 'oanda', symbol: 'EUR_USD' })`
    expect(detectWidgetShareMode(code, requiresKey)).toEqual({
      mode: 'snapshot',
      keyedVenues: ['oanda'],
      venues: ['oanda']
    })
  })

  it('classifies keyless venues as live', () => {
    const code = `await ctx.data.history({ provider: 'binance', symbol: 'BTCUSDT' })`
    expect(detectWidgetShareMode(code, requiresKey).mode).toBe('live')
  })

  it('one keyed venue among keyless ones forces snapshot', () => {
    const code = `
      await ctx.data.history({ provider: 'kraken', symbol: 'BTC/USD' })
      await ctx.data.history({ provider: 'oanda', symbol: 'EUR_USD' })
    `
    const result = detectWidgetShareMode(code, requiresKey)
    expect(result.mode).toBe('snapshot')
    expect(result.keyedVenues).toEqual(['oanda'])
  })

  it('unknown venues default to keyed (safe: snapshot)', () => {
    const code = `await ctx.data.history({ provider: 'mystery-venue' })`
    expect(detectWidgetShareMode(code, requiresKey).mode).toBe('snapshot')
  })

  it('ctx.data.http() alone is live (open proxy, no credentials)', () => {
    const code = `const r = await ctx.data.http({ url: 'https://api.example.com/x' })`
    expect(detectWidgetShareMode(code, requiresKey).mode).toBe('live')
  })

  it('no data calls at all is static', () => {
    expect(detectWidgetShareMode(`export function render(ctx) { ctx.mount('<b>hi</b>') }`, requiresKey).mode)
      .toBe('static')
  })
})

describe('screenSlug', () => {
  it('lowercases, strips accents and collapses separators', () => {
    expect(screenSlug('Écran Principal — FX!')).toBe('ecran-principal-fx')
  })

  it('falls back for names with no usable characters', () => {
    expect(screenSlug('💹💹')).toBe('screen')
  })

  it('deduplicates against taken slugs', () => {
    const taken = new Set(['screen-1', 'screen-1-2'])
    expect(screenSlug('Screen 1', taken)).toBe('screen-1-3')
  })

  it('matches the DB slug format constraint', () => {
    const re = /^[a-z0-9]([a-z0-9-]{0,58}[a-z0-9])?$/
    for (const name of ['A', 'Screen 1', '--weird--', 'Ünïcödé Nämé', 'x'.repeat(200)]) {
      expect(screenSlug(name)).toMatch(re)
    }
  })
})

describe('parseSharedWidgetMeta', () => {
  it('keeps valid entries and drops invalid modes and non-image thumbs', () => {
    const parsed = parseSharedWidgetMeta({
      a: { mode: 'live' },
      b: { mode: 'snapshot', thumb: 'data:image/jpeg;base64,abc', capturedAt: '2026-07-30T00:00:00Z', venues: ['oanda'] },
      c: { mode: 'snapshot', thumb: 'javascript:alert(1)' },
      d: { mode: 'nope' },
      e: 'not-an-object'
    })
    expect(Object.keys(parsed).sort()).toEqual(['a', 'b', 'c'])
    expect(parsed.a).toEqual({ mode: 'live' })
    expect(parsed.b?.thumb).toBe('data:image/jpeg;base64,abc')
    expect(parsed.b?.venues).toEqual(['oanda'])
    expect(parsed.c?.thumb).toBeUndefined()
  })

  it('returns empty for non-object jsonb', () => {
    expect(parseSharedWidgetMeta(null)).toEqual({})
    expect(parseSharedWidgetMeta([1, 2])).toEqual({})
    expect(parseSharedWidgetMeta('x')).toEqual({})
  })
})
