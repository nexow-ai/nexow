// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { validateSpec, type BotSpec } from '~/bots/contract'
import { previewLimit, previewSpec } from '~/bots/preview'
import type { Candle } from '~/connections/contract'

const mk = (closes: number[]): Candle[] =>
  closes.map((c, i) => ({ time: i, open: c, high: c, low: c, close: c, volume: 10 }))

const spec = (processor: string, params: Record<string, unknown>): BotSpec => {
  const r = validateSpec({
    processor,
    source: { provider: 'binance', symbol: 'BTCUSDT', interval: '1m' },
    params,
    signal: { topic: 'alert' }
  })
  if (!r.ok) throw new Error(r.error)
  return r.spec
}

describe('previewSpec', () => {
  it('reports a currently-met threshold condition with the observed value', () => {
    const p = previewSpec(spec('threshold', { op: 'gt', value: 100 }), mk([90, 110]), 1)
    expect(p.status).toBe('ok')
    expect(p.matched).toBe(true)
    expect(p.metrics).toEqual([{ key: 'observed', value: '110' }])
    expect(p.lastClose).toBe(110)
  })

  it('reports an unmet condition without pretending it would fire', () => {
    const p = previewSpec(spec('change', { lookback: 1, pct: 5, direction: 'up' }), mk([100, 101]), 1)
    expect(p.matched).toBe(false)
    expect(p.metrics[0]!.key).toBe('changePct')
  })

  it('reports RSI and volume conditions from processor state', () => {
    const rsi = previewSpec(spec('rsi', { period: 2, level: 30, direction: 'below' }), mk([3, 2, 1]), 1)
    expect(rsi.matched).toBe(true)
    expect(rsi.metrics).toEqual([{ key: 'rsi', value: '0' }])

    const candles = mk([1, 1, 1])
    candles[2]!.volume = 40
    const vol = previewSpec(spec('volume-spike', { lookback: 2, factor: 3 }), candles, 1)
    expect(vol.matched).toBe(true)
    expect(vol.metrics[0]).toEqual({ key: 'ratio', value: '4×' })
  })

  it('has no standing condition for crossover and digest — reports metrics only', () => {
    const cross = previewSpec(spec('crossover', { fast: 2, slow: 3 }), mk([1, 2, 3]), 1)
    expect(cross.matched).toBeNull()
    expect(cross.metrics.map((m) => m.key)).toEqual(['fastMa', 'slowMa', 'trend'])

    const dig = previewSpec(spec('digest', {}), mk([10, 20, 15]), 1)
    expect(dig.matched).toBeNull()
    expect(dig.metrics.map((m) => m.key)).toEqual(['high', 'low', 'changePct'])
  })

  it('surfaces insufficient data as an error, not a false negative', () => {
    const p = previewSpec(spec('crossover', { fast: 2, slow: 30 }), mk([1, 2, 3]), 1)
    expect(p.status).toBe('error')
    expect(p.error).toContain('need')
  })
})

describe('previewLimit', () => {
  it('covers the widest window the params need, bounded to the venue cap', () => {
    expect(previewLimit(spec('crossover', { fast: 9, slow: 21 }))).toBe(60)
    expect(previewLimit(spec('change', { lookback: 200, pct: 5 }))).toBe(202)
    expect(previewLimit(spec('change', { lookback: 500, pct: 5 }))).toBe(300)
    expect(previewLimit(spec('rsi', { period: 14, level: 30 }))).toBe(60)
  })
})
