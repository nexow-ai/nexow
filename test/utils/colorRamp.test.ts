// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { rampFromHex, paletteRamp, hexToChromaHue, SHADES } from '~/utils/colorRamp'

describe('paletteRamp', () => {
  it('maps every shade to the Tailwind color variable', () => {
    const ramp = paletteRamp('indigo')
    expect(Object.keys(ramp).map(Number)).toEqual([...SHADES])
    expect(ramp[500]).toBe('var(--color-indigo-500)')
    expect(ramp[950]).toBe('var(--color-indigo-950)')
  })
})

describe('rampFromHex', () => {
  it('produces an oklch() string for all 11 stops', () => {
    const ramp = rampFromHex('#6366f1')
    expect(Object.keys(ramp)).toHaveLength(11)
    for (const s of SHADES) expect(ramp[s]).toMatch(/^oklch\([\d.]+ [\d.]+ [\d.]+\)$/)
  })

  it('keeps a stable hue across the ramp (only lightness/chroma vary)', () => {
    const { h } = hexToChromaHue('#6366f1')
    const ramp = rampFromHex('#6366f1')
    for (const s of SHADES) {
      const hue = Number(ramp[s].split(' ')[2]!.replace(')', ''))
      expect(hue).toBeCloseTo(h, 1)
    }
  })

  it('lightens toward 50 and darkens toward 950', () => {
    const ramp = rampFromHex('#dc2626')
    const l = (v: string) => Number(v.slice('oklch('.length).split(' ')[0])
    expect(l(ramp[50])).toBeGreaterThan(l(ramp[500]))
    expect(l(ramp[500])).toBeGreaterThan(l(ramp[950]))
  })

  it('accepts shorthand hex', () => {
    expect(() => rampFromHex('#f00')).not.toThrow()
  })
})
