// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { widgetGlyph } from '~/widgets/widgetGlyph'

describe('widgetGlyph', () => {
  it('keeps the market words it always knew', () => {
    expect(widgetGlyph('BTC/USDT 1h candles')).toBe('i-lucide-chart-candlestick')
    expect(widgetGlyph('ETH order book depth chart')).toBe('i-lucide-chart-column-stacked')
    expect(widgetGlyph('Crypto heatmap')).toBe('i-lucide-grid-3x3')
    expect(widgetGlyph('RSI 14')).toBe('i-lucide-activity')
  })

  it('gives everyday widgets a glyph, in English, French or Spanish', () => {
    expect(widgetGlyph('Météo Lausanne')).toBe('i-lucide-cloud-sun')
    expect(widgetGlyph('Daily Pilates Routine')).toBe('i-lucide-heart-pulse')
    expect(widgetGlyph('Entraînement du matin')).toBe('i-lucide-dumbbell')
    expect(widgetGlyph('Plan Leysin')).toBe('i-lucide-mountain')
    expect(widgetGlyph('Compteur d’eau')).toBe('i-lucide-glass-water')
    expect(widgetGlyph('Recetas de cocina')).toBe('i-lucide-utensils')
    expect(widgetGlyph('QoQa Deals')).toBe('i-lucide-tag')
  })

  it('matches short words whole and long ones at word starts only', () => {
    expect(widgetGlyph('Plan de travail')).toBe('i-lucide-calendar-days')
    expect(widgetGlyph('All versions')).toBeNull()
    expect(widgetGlyph('Barcelona')).toBeNull()
    expect(widgetGlyph('J-25 avant la course')).toBe('i-lucide-hourglass')
  })
})
