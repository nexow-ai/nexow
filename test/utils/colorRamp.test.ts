// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { rampFromHex, rampFromGradient, rgbHueRamp, RGB_CHROMA, neutralRampFromHex, paletteRamp, hexToChromaHue, isHex, SHADES } from '~/utils/appearance/colorRamp'

describe('paletteRamp', () => {
  it('maps every shade to the Tailwind color variable', () => {
    const ramp = paletteRamp('cyan')
    expect(Object.keys(ramp).map(Number)).toEqual([...SHADES])
    expect(ramp[500]).toBe('var(--color-cyan-500)')
    expect(ramp[950]).toBe('var(--color-cyan-950)')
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

  it('falls back to a valid ramp for non-hex input (never NaN)', () => {
    for (const bad of ['not-a-color', '#zzz', '', '#12']) {
      const ramp = rampFromHex(bad)
      expect(JSON.stringify(ramp)).not.toContain('NaN')
      for (const s of SHADES) expect(ramp[s]).toMatch(/^oklch\([\d.]+ [\d.]+ [\d.]+\)$/)
    }
  })
})

describe('rampFromGradient', () => {
  it('produces an oklch() string for all 11 stops', () => {
    const ramp = rampFromGradient('#22d3ee', '#b072ff')
    expect(Object.keys(ramp)).toHaveLength(11)
    for (const s of SHADES) expect(ramp[s]).toMatch(/^oklch\([\d.]+ [\d.]+ [\d.]+\)$/)
  })

  it('shifts hue from the first stop toward the second', () => {
    const ramp = rampFromGradient('#22d3ee', '#b072ff')
    const hue = (v: string) => Number(v.split(' ')[2]!.replace(')', ''))
    expect(hue(ramp[50])).toBeCloseTo(hexToChromaHue('#22d3ee').h, 1)
    expect(hue(ramp[950])).toBeCloseTo(hexToChromaHue('#b072ff').h, 1)
  })
})

describe('neutralRampFromHex', () => {
  const chroma = (v: string) => Number(v.slice('oklch('.length).split(' ')[1])

  it('clamps chroma low so a vivid pick still reads as a tinted gray', () => {
    const ramp = neutralRampFromHex('#0000ff') // pure blue — high chroma source
    for (const s of SHADES) expect(chroma(ramp[s])).toBeLessThanOrEqual(0.035)
  })

  it('keeps the source hue and never produces NaN (incl. bad input)', () => {
    const { h } = hexToChromaHue('#268bd2')
    const ramp = neutralRampFromHex('#268bd2')
    const hue = (v: string) => Number(v.split(' ')[2]!.replace(')', ''))
    for (const s of SHADES) expect(hue(ramp[s])).toBeCloseTo(h, 1)
    expect(JSON.stringify(neutralRampFromHex('nope'))).not.toContain('NaN')
  })
})

describe('rgbHueRamp', () => {
  it('binds every stop to the animated hue variable', () => {
    const ramp = rgbHueRamp()
    expect(Object.keys(ramp).map(Number)).toEqual([...SHADES])
    for (const s of SHADES) {
      expect(ramp[s]).toMatch(/^oklch\([\d.]+ [\d.]+ var\(--nexow-rgb-hue\)\)$/)
    }
    expect(ramp[500]).toBe(`oklch(0.637 ${RGB_CHROMA} var(--nexow-rgb-hue))`)
  })
})

describe('isHex', () => {
  it('accepts #rgb and #rrggbb (with or without #), rejects everything else', () => {
    for (const ok of ['#fff', 'fff', '#6366f1', '6366F1']) expect(isHex(ok)).toBe(true)
    for (const bad of ['#zzz', '#12', 'rgb(0,0,0)', '', '#1234', 42, null, undefined]) {
      expect(isHex(bad as unknown)).toBe(false)
    }
  })
})
