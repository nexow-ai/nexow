// @vitest-environment node
//
// The "Surprise me" roller. The property that actually matters is the one the
// button's honesty rests on: a roll NEVER proposes something the account can't
// render. If it did, the click would produce a theme the apply layer silently
// folds back — the exact "it applied but nothing happened" lie the tier gates
// exist to prevent.
//
// Everything else here is about the roll being a THEME rather than noise: it
// stays a well-formed canonical look, and it doesn't invent colour-domain
// overrides that would fight the neutral ramp it just picked.

import { describe, it, expect } from 'vitest'
import { rollAppearance, hslToHex, rollSpaceSize } from '~/themes/generator'
import {
  defaultAppearance, gatePremiumPrefs, requiredTier, sanitizePrefs, sameLook,
  CANVAS_PATTERNS, SPLASH_LOADERS
} from '~/composables/settings/useAppearance'
import { APPEARANCE_TIERS, meetsTier, type AppearanceTier } from '~/billing/entitlements'

/** A deterministic stand-in for Math.random: a fixed-step walk over [0,1). */
function seeded(seed: number) {
  let x = seed
  return () => {
    x = (x * 1664525 + 1013904223) % 4294967296
    return x / 4294967296
  }
}

/** 200 rolls per tier — enough that every branch (palette / named gradient /
 *  built gradient, aurora on and off) is exercised many times over. */
function rolls(tier: AppearanceTier, n = 200) {
  const out = []
  for (let i = 0; i < n; i++) out.push(rollAppearance(defaultAppearance(), { tier, rand: seeded(i * 7919 + 13) }))
  return out
}

describe('rollAppearance', () => {
  it('never rolls above the tier it was given', () => {
    for (const tier of APPEARANCE_TIERS) {
      for (const p of rolls(tier)) {
        expect(meetsTier(tier, requiredTier(p))).toBe(true)
      }
    }
  })

  it('is a no-op through the gate — what it rolls is what renders', () => {
    for (const tier of APPEARANCE_TIERS) {
      for (const p of rolls(tier, 60)) {
        // Identity, not deep-equality: gatePremiumPrefs returns `p` itself when
        // nothing needs folding, so this is the strongest possible assertion.
        expect(gatePremiumPrefs(p, tier)).toBe(p)
      }
    }
  })

  it('reaches the paid options when the tier allows it', () => {
    const sponsor = rolls('sponsor')
    const patterns = new Set(sponsor.map(p => p.canvasPattern))
    const loaders = new Set(sponsor.map(p => p.splashLoader))
    // Sponsor-only members show up…
    expect([...patterns].some(k => k === 'topo' || k === 'circuit')).toBe(true)
    expect([...loaders].some(k => k === 'ripple' || k === 'comet')).toBe(true)
    // …and hand-built gradients do too.
    expect(sponsor.some(p => p.themes.light.accent.type === 'customGradient')).toBe(true)

    // A free roll reaches neither, however many times it's rolled.
    const free = rolls('free')
    for (const p of free) {
      expect(['dots', 'none']).toContain(p.canvasPattern)
      expect(['rounded', 'horizontal', 'bars']).toContain(p.splashLoader)
      expect(p.canvasAurora).toBe(false)
      expect(p.rgbMode).toBe(false)
      expect(['palette', 'custom']).toContain(p.themes.light.accent.type)
    }
  })

  it('returns a canonical, already-sanitized look', () => {
    for (const p of rolls('sponsor', 40)) {
      expect(p.activePreset).toBeNull()
      expect(p.mode).toBe('system')
      // Round-tripping through the sanitizer changes nothing: every rolled value
      // is already inside its enum, and every rolled hex is well-formed.
      expect(sanitizePrefs(p)).toEqual(p)
    }
  })

  it('leaves the colour domains alone — those are for hand-tuning', () => {
    for (const p of rolls('sponsor', 40)) {
      for (const mode of ['light', 'dark'] as const) {
        expect(Object.values(p.themes[mode].surfaces).every(v => v === null)).toBe(true)
        expect(Object.values(p.themes[mode].text).every(v => v === null)).toBe(true)
        expect(Object.values(p.themes[mode].panels).every(v => v === null)).toBe(true)
      }
    }
  })

  it('keeps the aurora off over a busy backdrop', () => {
    for (const p of rolls('sponsor')) {
      if (p.canvasAurora) expect(['dots', 'none', 'noise']).toContain(p.canvasPattern)
    }
  })

  it('actually rolls something different each time', () => {
    const seen = new Set(rolls('sponsor', 40).map(p => JSON.stringify(p)))
    expect(seen.size).toBeGreaterThan(30)
    expect(rolls('sponsor', 1).every(p => !sameLook(p, defaultAppearance()))).toBe(true)
  })
})

describe('hslToHex', () => {
  it('produces well-formed hex for the wheel, including out-of-range hues', () => {
    for (const h of [-400, -1, 0, 120, 240, 359, 360, 720]) {
      expect(hslToHex(h, 70, 50)).toMatch(/^#[0-9a-f]{6}$/)
    }
  })

  it('hits the achromatic ends exactly', () => {
    expect(hslToHex(200, 0, 0)).toBe('#000000')
    expect(hslToHex(200, 0, 100)).toBe('#ffffff')
  })
})

describe('rollSpaceSize', () => {
  it('grows with the tier — the number IS the pitch', () => {
    const free = rollSpaceSize('free')
    const supporter = rollSpaceSize('supporter')
    const sponsor = rollSpaceSize('sponsor')
    expect(free).toBeGreaterThan(0)
    expect(supporter).toBeGreaterThan(free)
    expect(sponsor).toBeGreaterThan(supporter)
    // Sanity: the counted enums alone are a big space, so the "1 of N" line is
    // never embarrassing.
    expect(free).toBeGreaterThan(100_000)
  })

  it('counts only members that exist', () => {
    expect(Object.keys(CANVAS_PATTERNS).length).toBeGreaterThan(0)
    expect(Object.keys(SPLASH_LOADERS).length).toBeGreaterThan(0)
  })
})
