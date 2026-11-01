// @vitest-environment node
//
// The Kwami panel's pickers as data: the quick color palettes (kwami-app's
// useColorPalettes) and the skin/preset catalogue. Whatever they produce goes
// straight into the blob config, which only accepts #rrggbb — so every palette
// roll must be one, whatever the dice say.
import { describe, it, expect } from 'vitest'
import { PALETTE_IDS, PALETTE_ICONS, hslToHex, paletteSwatch, rollPalette } from '~/kwami/palettes'
import { SKIN_FAMILIES, orderSkins, presetIcon, skinFamily, skinSwatch } from '~/kwami/catalog'
import { sanitizeBlobConfig } from '~/kwami/blobConfig'

const HEX = /^#[0-9a-f]{6}$/

/** A tiny deterministic PRNG, so the extremes of every range get exercised. */
function seeded(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 2 ** 32
  }
}

describe('hslToHex', () => {
  it('hits the primaries and the poles', () => {
    expect(hslToHex(0, 100, 50)).toBe('#ff0000')
    expect(hslToHex(120, 100, 50)).toBe('#00ff00')
    expect(hslToHex(240, 100, 50)).toBe('#0000ff')
    expect(hslToHex(0, 0, 100)).toBe('#ffffff')
    expect(hslToHex(0, 0, 0)).toBe('#000000')
  })

  it('wraps the hue and clamps saturation and lightness', () => {
    expect(hslToHex(360 + 120, 100, 50)).toBe('#00ff00')
    expect(hslToHex(-120, 100, 50)).toBe('#0000ff')
    // Generators push lightness past 100 (pastel 82 + 8 + …) and saturation past 100.
    expect(hslToHex(30, 150, 120)).toBe('#ffffff')
  })
})

describe('rollPalette', () => {
  it('always yields three valid colors the config will keep, for every palette', () => {
    const random = seeded(42)
    for (const id of PALETTE_IDS) {
      for (let i = 0; i < 50; i++) {
        const c = rollPalette(id, random)
        expect([c.x, c.y, c.z].every(v => HEX.test(v))).toBe(true)
        expect(sanitizeBlobConfig({ colors: c }).colors).toEqual(c)
      }
    }
  })

  it('also holds at the very ends of the dice', () => {
    for (const id of PALETTE_IDS) {
      for (const edge of [0, 0.999999]) {
        const c = rollPalette(id, () => edge)
        expect([c.x, c.y, c.z].every(v => HEX.test(v))).toBe(true)
      }
    }
  })

  it('rolls a new variation each press', () => {
    const random = seeded(7)
    expect(rollPalette('triadic', random)).not.toEqual(rollPalette('triadic', random))
  })

  it('is what its name says — monochrome keeps one hue, triadic spreads three', () => {
    const mono = rollPalette('monochrome', () => 0.5)
    const tri = rollPalette('triadic', () => 0)
    expect(tri).toEqual({ x: hslToHex(0, 60, 50), y: hslToHex(120, 60, 50), z: hslToHex(240, 60, 50) })
    // Same hue, rising lightness: the red channel ordering follows lightness.
    expect(new Set([mono.x, mono.y, mono.z]).size).toBe(3)
  })
})

describe('paletteSwatch', () => {
  it('is stable, so the buttons do not flicker on re-render', () => {
    for (const id of PALETTE_IDS) expect(paletteSwatch(id)).toEqual(paletteSwatch(id))
  })

  it('has an icon for every palette', () => {
    for (const id of PALETTE_IDS) expect(PALETTE_ICONS[id]).toMatch(/^i-lucide-/)
  })
})

describe('skin catalogue', () => {
  it('sorts the library skins into kwami-app\'s order and keeps unknown ones at the end', () => {
    expect(orderSkins(['outlined', 'mystery', 'radial', 'chrome'])).toEqual(['radial', 'chrome', 'outlined', 'mystery'])
    expect(Object.keys(SKIN_FAMILIES)).toHaveLength(22)
  })

  it('puts a skin it does not know under core, so it still shows somewhere', () => {
    expect(skinFamily('chrome')).toBe('material')
    expect(skinFamily('halftone')).toBe('stylized')
    expect(skinFamily('mystery')).toBe('core')
  })

  it('paints each preview in the blob\'s own colors', () => {
    const c = { x: '#112233', y: '#445566', z: '#778899' }
    expect(skinSwatch('radial', c)).toContain('#112233')
    expect(skinSwatch('radial', c)).toContain('#778899')
    expect(skinSwatch('mystery', c)).toContain('#445566')
  })
})

describe('presetIcon', () => {
  it('maps the library\'s Phosphor names onto lucide, with a fallback', () => {
    expect(presetIcon('ph:lightning-duotone')).toBe('i-lucide-zap')
    expect(presetIcon('ph:planet-duotone')).toBe('i-lucide-orbit')
    expect(presetIcon('ph:something-new-duotone')).toBe('i-lucide-sparkle')
    expect(presetIcon(undefined)).toBe('i-lucide-sparkle')
  })
})
