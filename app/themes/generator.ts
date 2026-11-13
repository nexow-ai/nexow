// "Surprise me" — roll a whole coherent look in one click.
//
// Not a random-value-per-field shuffle: that produces garbage roughly every time.
// The roll picks ONE base hue and derives everything from it by colour-theory
// relationship (analogous / complementary / triad), then picks structure from
// curated combinations, so what comes out reads like a designed theme rather than
// a dice throw. Light and dark are rolled from the SAME hue with per-mode
// treatments, so the two halves of the theme are recognisably siblings.
//
// The roll is TIER-AWARE by construction: it only ever proposes what the account
// can render, so a free roll never quietly produces a theme that the apply layer
// will fold back. That makes the button an honest preview of the tier as well —
// a Sponsor roll can reach for custom gradients and tuned aurora, a free one
// can't, and the difference is visible in one click.
//
// Pure and DOM-free: `rand` is injectable so the whole thing is testable.

import { meetsTier, type AppearanceTier } from '~/billing/entitlements'
import {
  PALETTES, NEUTRALS, RADII, WIDGET_RADII, DENSITIES, LETTER_SPACINGS, GLASS_LEVELS,
  CANVAS_PATTERN_SCALES, CANVAS_VIGNETTES, SANS_FONTS, MONO_FONTS,
  GRADIENT_ACCENTS, GRADIENT_ANGLES, DEFAULT_GRADIENT_ANGLE, canonicalLook,
  type AppearancePrefs, type Accent
} from '~/composables/settings/useAppearance'
import {
  CANVAS_PATTERN_TIER, SPLASH_LOADER_TIER, ELEVATION_TIER, WIDGET_SURFACE_TIER,
  WIDGET_HOVER_TIER, PANEL_GLASS_TIER, AURORA_MOTION_TIER, FEATURE_TIER
} from '~/themes/tiers'

export type Rand = () => number

function pick<T>(items: readonly T[], rand: Rand): T {
  return items[Math.floor(rand() * items.length)] ?? items[0]!
}
function chance(p: number, rand: Rand): boolean {
  return rand() < p
}
/** The members of an enum-ish table this tier can actually use. */
function allowed<K extends string>(tiers: Record<K, AppearanceTier>, tier: AppearanceTier): K[] {
  return (Object.keys(tiers) as K[]).filter(k => meetsTier(tier, tiers[k]))
}

// ---- colour ------------------------------------------------------------------

/** HSL → #rrggbb. Kept local (and tiny) so the generator stays a leaf module —
 *  colorRamp works in oklch on hex input and has no hue-wheel entry point. */
export function hslToHex(h: number, s: number, l: number): string {
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100)
  const f = (n: number) => {
    const k = (n + ((h % 360) + 360) / 30) % 12
    const c = l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))
    return Math.round(255 * c).toString(16).padStart(2, '0')
  }
  return `#${f(0)}${f(8)}${f(4)}`
}

/** The three relationships a second stop can hold to the first. Analogous reads
 *  calm, complementary reads loud, triad reads playful — all three stay coherent,
 *  which a random second hue would not. */
const HARMONIES = [
  { name: 'analogous', shift: 34 },
  { name: 'analogous-wide', shift: 58 },
  { name: 'complementary', shift: 172 },
  { name: 'triad', shift: 120 }
] as const

/** A gradient accent built from a base hue and one harmonic partner. */
function buildGradient(hue: number, dark: boolean, rand: Rand): Accent {
  const harmony = pick(HARMONIES, rand)
  const sat = dark ? 72 + rand() * 18 : 62 + rand() * 20
  const light = dark ? 56 + rand() * 8 : 48 + rand() * 8
  const from = hslToHex(hue, sat, light)
  const to = hslToHex(hue + harmony.shift, sat - 6, light + (dark ? 4 : -4))
  // A mid stop only earns its place on the wider spreads; on an analogous pair
  // it just muddies two colours that already sit next to each other.
  const mid = harmony.shift > 90 && chance(0.5, rand)
    ? hslToHex(hue + harmony.shift / 2, sat - 12, light + 6)
    : null
  return {
    type: 'customGradient',
    from,
    to,
    mid,
    angle: chance(0.7, rand) ? DEFAULT_GRADIENT_ANGLE : pick(GRADIENT_ANGLES, rand)
  }
}

/** The accent for one mode, at the richest flavour the tier allows. */
function rollAccent(hue: number, dark: boolean, tier: AppearanceTier, rand: Rand): Accent {
  const canGradient = meetsTier(tier, FEATURE_TIER.gradientAccent)
  const canBuild = meetsTier(tier, FEATURE_TIER.customGradient)

  if (canBuild && chance(0.45, rand)) return buildGradient(hue, dark, rand)
  if (canGradient && chance(0.4, rand)) return { type: 'gradient', name: pick(GRADIENT_ACCENTS, rand) }
  // Free rolls alternate between a named palette (safe, recognisable) and a hue
  // mixed straight from the roll — the same base colour, just flat.
  if (chance(0.5, rand)) return { type: 'palette', name: pick(PALETTES, rand) }
  return { type: 'custom', hex: hslToHex(hue, dark ? 74 : 66, dark ? 58 : 48) }
}

// ---- the roll ----------------------------------------------------------------

export interface RollOptions {
  /** What the account may use. Nothing above this tier is ever proposed. */
  tier: AppearanceTier
  rand?: Rand
}

/**
 * A complete rolled look. `base` supplies the fields a roll deliberately leaves
 * alone (mode, and anything future that isn't part of "the look"); everything
 * visual is replaced. The result is run through canonicalLook, so it's already in
 * the shape a saved theme takes.
 */
export function rollAppearance(base: AppearancePrefs, opts: RollOptions): AppearancePrefs {
  const rand = opts.rand ?? Math.random
  const tier = opts.tier
  const hue = Math.floor(rand() * 360)

  const patterns = allowed(CANVAS_PATTERN_TIER, tier)
  const loaders = allowed(SPLASH_LOADER_TIER, tier)
  const elevations = allowed(ELEVATION_TIER, tier)
  const surfaces = allowed(WIDGET_SURFACE_TIER, tier)
  const hovers = allowed(WIDGET_HOVER_TIER, tier)
  const panelGlasses = allowed(PANEL_GLASS_TIER, tier)
  const auroraMotions = allowed(AURORA_MOTION_TIER, tier)

  const canAurora = meetsTier(tier, FEATURE_TIER.canvasAurora)
  // A busy pattern under a drifting aurora is soup; the aurora only comes out
  // over the quieter backdrops.
  const pattern = pick(patterns, rand)
  const calmBackdrop = pattern === 'dots' || pattern === 'none' || pattern === 'noise'

  const next: AppearancePrefs = {
    ...base,
    themes: {
      light: { ...base.themes.light, accent: rollAccent(hue, false, tier, rand), neutral: pick(NEUTRALS, rand), neutralCustom: null },
      dark: { ...base.themes.dark, accent: rollAccent(hue, true, tier, rand), neutral: pick(NEUTRALS, rand), neutralCustom: null }
    },
    radius: pick(Object.keys(RADII) as (keyof typeof RADII)[], rand),
    widgetRadius: pick(Object.keys(WIDGET_RADII) as (keyof typeof WIDGET_RADII)[], rand),
    density: pick(Object.keys(DENSITIES) as (keyof typeof DENSITIES)[], rand),
    letterSpacing: pick(Object.keys(LETTER_SPACINGS) as (keyof typeof LETTER_SPACINGS)[], rand),
    fonts: {
      sans: pick(Object.keys(SANS_FONTS), rand),
      mono: pick(Object.keys(MONO_FONTS), rand)
    },
    elevation: pick(elevations, rand) as AppearancePrefs['elevation'],
    glass: pick(Object.keys(GLASS_LEVELS) as (keyof typeof GLASS_LEVELS)[], rand),
    canvasPattern: pattern as AppearancePrefs['canvasPattern'],
    canvasPatternScale: pick(Object.keys(CANVAS_PATTERN_SCALES) as (keyof typeof CANVAS_PATTERN_SCALES)[], rand),
    canvasVignette: pick(Object.keys(CANVAS_VIGNETTES) as (keyof typeof CANVAS_VIGNETTES)[], rand),
    canvasAurora: canAurora && calmBackdrop && chance(0.55, rand),
    auroraMotion: pick(auroraMotions, rand) as AppearancePrefs['auroraMotion'],
    widgetSurface: pick(surfaces, rand) as AppearancePrefs['widgetSurface'],
    widgetHover: pick(hovers, rand) as AppearancePrefs['widgetHover'],
    panelGlass: pick(panelGlasses, rand) as AppearancePrefs['panelGlass'],
    panelGlow: meetsTier(tier, FEATURE_TIER.panelGlow) && chance(0.3, rand),
    panelAccentBorder: chance(0.3, rand),
    panelEdgeBeam: meetsTier(tier, FEATURE_TIER.panelEdgeBeam) && chance(0.25, rand),
    profileGlow: meetsTier(tier, FEATURE_TIER.profileGlow) && chance(0.35, rand),
    rgbMode: meetsTier(tier, FEATURE_TIER.rgbMode) && chance(0.12, rand),
    splashLoader: pick(loaders, rand) as AppearancePrefs['splashLoader'],
    // Personal, not a look: a roll keeps the avatar splash as it was, only
    // dropping it when this tier can't render it.
    splashAvatar: base.splashAvatar && meetsTier(tier, FEATURE_TIER.splashAvatar)
  }

  // Colour DOMAINS (surfaces/text/panels/…) are deliberately left as they are:
  // a roll that also invented eight surface colours would fight the neutral ramp
  // it just picked, and those overrides are where hand-tuning belongs.
  return canonicalLook(next)
}

/** How many distinct looks a roll at this tier can reach, for the "1 of N" line
 *  in the UI. A LOWER BOUND by construction — hue and the harmonic stops are
 *  continuous, so the real space is far larger; this counts only the enums. */
export function rollSpaceSize(tier: AppearanceTier): number {
  const counts = [
    PALETTES.length,
    NEUTRALS.length,
    Object.keys(RADII).length,
    Object.keys(WIDGET_RADII).length,
    Object.keys(DENSITIES).length,
    Object.keys(LETTER_SPACINGS).length,
    Object.keys(GLASS_LEVELS).length,
    Object.keys(CANVAS_PATTERN_SCALES).length,
    Object.keys(CANVAS_VIGNETTES).length,
    Object.keys(SANS_FONTS).length,
    Object.keys(MONO_FONTS).length,
    allowed(CANVAS_PATTERN_TIER, tier).length,
    allowed(SPLASH_LOADER_TIER, tier).length,
    allowed(ELEVATION_TIER, tier).length,
    allowed(WIDGET_SURFACE_TIER, tier).length,
    allowed(WIDGET_HOVER_TIER, tier).length,
    allowed(PANEL_GLASS_TIER, tier).length,
    allowed(AURORA_MOTION_TIER, tier).length
  ]
  return counts.reduce((a, b) => a * Math.max(b, 1), 1)
}
