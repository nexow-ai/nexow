// @vitest-environment node
//
// The premium-UI gate. Two halves, both money-adjacent enough to pin down:
//   1. hasPremiumUi  — does this billing row entitle the account?
//   2. gatePremiumPrefs — what does an UNentitled account actually render?
//
// The second one carries the invariant that matters for people's data: gating is
// a RENDER-time downgrade, never a write. A lapsed subscription must not rewrite
// saved themes, and re-subscribing has to bring the look straight back.

import { describe, it, expect } from 'vitest'
import {
  hasPremiumUi, appearanceTier, meetsTier, ENTITLED_SUBSCRIPTION_STATUSES, PREMIUM_UI_PLANS
} from '~/billing/entitlements'
import {
  gatePremiumPrefs, usesPremiumAppearance, requiredTier, defaultAppearance, sanitizePrefs,
  isPremiumCanvasPattern, isPremiumSplashLoader,
  CANVAS_PATTERNS, SPLASH_LOADERS
} from '~/composables/settings/useAppearance'
import {
  CANVAS_PATTERN_TIER, SPLASH_LOADER_TIER, ELEVATION_TIER,
  WIDGET_SURFACE_TIER, WIDGET_HOVER_TIER, PANEL_GLASS_TIER, AURORA_MOTION_TIER
} from '~/themes/tiers'

describe('hasPremiumUi', () => {
  it('entitles the paid plans on an active subscription', () => {
    for (const plan of PREMIUM_UI_PLANS) {
      expect(hasPremiumUi(plan, 'active')).toBe(true)
      expect(hasPremiumUi(plan, 'trialing')).toBe(true)
    }
  })

  it('keeps entitlement through dunning (past_due) — Stripe is still retrying', () => {
    expect(hasPremiumUi('supporter', 'past_due')).toBe(true)
  })

  it('drops entitlement on terminal subscription states', () => {
    for (const status of ['canceled', 'unpaid', 'incomplete', 'incomplete_expired', 'paused']) {
      expect(hasPremiumUi('sponsor', status)).toBe(false)
    }
  })

  it('never entitles the free plan, whatever the status says', () => {
    for (const status of ENTITLED_SUBSCRIPTION_STATUSES) {
      expect(hasPremiumUi('free', status)).toBe(false)
    }
  })

  it('entitles partner unconditionally — it may carry no Stripe subscription', () => {
    expect(hasPremiumUi('partner', null)).toBe(true)
    expect(hasPremiumUi('partner', 'canceled')).toBe(true)
  })

  it('treats missing / unknown plan state as unentitled', () => {
    expect(hasPremiumUi(null, 'active')).toBe(false)
    expect(hasPremiumUi(undefined, undefined)).toBe(false)
    expect(hasPremiumUi('enterprise', 'active')).toBe(false)
  })
})

describe('premium appearance classification', () => {
  it('leaves the historical defaults on the free tier', () => {
    const d = defaultAppearance()
    expect(isPremiumCanvasPattern(d.canvasPattern)).toBe(false)
    expect(isPremiumSplashLoader(d.splashLoader)).toBe(false)
    expect(usesPremiumAppearance(d)).toBe(false)
  })

  it('classifies every canvas pattern and loader', () => {
    // Guards against a new enum value silently landing on the wrong side.
    expect(Object.keys(CANVAS_PATTERNS).filter(k => isPremiumCanvasPattern(k as never)).sort())
      .toEqual(['circuit', 'crosshatch', 'diamonds', 'grid', 'iso', 'lines', 'noise', 'rings', 'topo'])
    expect(Object.keys(SPLASH_LOADERS).filter(k => isPremiumSplashLoader(k as never)).sort())
      .toEqual(['comet', 'orbit', 'pulse', 'ripple', 'shimmer'])
  })

  it('keeps the brand logo for Elite only, and only from a safe URL', () => {
    const p = sanitizePrefs({ brandLogo: 'https://cdn.example.com/logo.svg' })
    expect(p.brandLogo).toBe('https://cdn.example.com/logo.svg')
    expect(requiredTier(p)).toBe('sponsor')
    expect(gatePremiumPrefs(p, 'supporter').brandLogo).toBeNull()
    expect(gatePremiumPrefs(p, 'sponsor').brandLogo).toBe('https://cdn.example.com/logo.svg')
    expect(sanitizePrefs({ brandLogo: 'javascript:alert(1)' }).brandLogo).toBeNull()
    expect(sanitizePrefs({ brandLogo: 'http://cdn.example.com/logo.png' }).brandLogo).toBeNull()
    // The retired avatar brand mode falls back to the icon.
    expect(sanitizePrefs({ logo: 'account' }).logo).toBe('short')
  })

  // Every enum member must carry a price. A key added to the enum without an
  // entry in the tier table would read as `undefined` and quietly become free.
  it('prices every member of every tiered enum', () => {
    const tables = [
      [CANVAS_PATTERNS, CANVAS_PATTERN_TIER],
      [SPLASH_LOADERS, SPLASH_LOADER_TIER]
    ] as const
    for (const [members, tiers] of tables) {
      for (const key of Object.keys(members)) {
        expect(['free', 'supporter', 'sponsor']).toContain((tiers as Record<string, string>)[key])
      }
    }
    // …and the structural tables keep their shipped value on the free tier, so a
    // lapsed account never has its DEFAULT look downgraded to something else.
    expect(ELEVATION_TIER.raised).toBe('free')
    expect(WIDGET_SURFACE_TIER.default).toBe('free')
    expect(WIDGET_HOVER_TIER.default).toBe('free')
    expect(PANEL_GLASS_TIER.off).toBe('free')
    expect(AURORA_MOTION_TIER.balanced).toBe('free')
  })

  it('reports the tier a look needs, at its most expensive part', () => {
    const p = defaultAppearance()
    expect(requiredTier(p)).toBe('free')

    p.canvasPattern = 'grid' // Supporter
    expect(requiredTier(p)).toBe('supporter')

    p.splashLoader = 'comet' // Sponsor — the maximum wins
    expect(requiredTier(p)).toBe('sponsor')
  })

  it('prices a gradient accent at Supporter and a hand-built one at Sponsor', () => {
    const named = defaultAppearance()
    named.themes.light.accent = { type: 'gradient', name: 'aurora' }
    expect(requiredTier(named)).toBe('supporter')

    const built = defaultAppearance()
    built.themes.dark.accent = { type: 'customGradient', from: '#112233', to: '#445566', mid: null, angle: 135 }
    expect(requiredTier(built)).toBe('sponsor')

    const rgb = defaultAppearance()
    rgb.rgbMode = true
    expect(requiredTier(rgb)).toBe('sponsor')
  })

  it('prices the profile-picture splash at Supporter and folds it back below that', () => {
    const p = defaultAppearance()
    expect(p.splashAvatar).toBe(false)
    p.splashAvatar = true
    expect(requiredTier(p)).toBe('supporter')
    expect(gatePremiumPrefs(p, 'free').splashAvatar).toBe(false)
    expect(gatePremiumPrefs(p, 'supporter')).toBe(p)
  })

  it('clamps a non-boolean splashAvatar to off', () => {
    expect(sanitizePrefs({ splashAvatar: 'yes' }).splashAvatar).toBe(false)
    expect(sanitizePrefs({ splashAvatar: true }).splashAvatar).toBe(true)
  })
})

describe('appearanceTier', () => {
  it('separates Supporter from Sponsor', () => {
    expect(appearanceTier('supporter', 'active')).toBe('supporter')
    expect(appearanceTier('sponsor', 'active')).toBe('sponsor')
  })

  it('lands Partner on the top tier, with or without a subscription row', () => {
    expect(appearanceTier('partner', null)).toBe('sponsor')
    expect(appearanceTier('partner', 'canceled')).toBe('sponsor')
  })

  it('drops to free on a terminal status or an unknown plan', () => {
    expect(appearanceTier('sponsor', 'canceled')).toBe('free')
    expect(appearanceTier('enterprise', 'active')).toBe('free')
    expect(appearanceTier(null, null)).toBe('free')
  })

  it('is ORDERED — Sponsor is a superset of Supporter, never an alternative', () => {
    expect(meetsTier('sponsor', 'supporter')).toBe(true)
    expect(meetsTier('supporter', 'sponsor')).toBe(false)
    expect(meetsTier('free', 'free')).toBe(true)
    expect(meetsTier('free', 'supporter')).toBe(false)
  })
})

describe('gatePremiumPrefs', () => {
  function premiumPrefs() {
    const p = defaultAppearance()
    p.canvasPattern = 'crosshatch'
    p.canvasAurora = true
    p.splashLoader = 'orbit'
    p.brandLogo = 'https://cdn.example.com/logo.png'
    return p
  }

  it('is the identity for an entitled account', () => {
    const p = premiumPrefs()
    expect(gatePremiumPrefs(p, 'sponsor')).toBe(p)
  })

  it('returns the same object untouched when nothing premium is asked for', () => {
    const p = defaultAppearance()
    p.radius = 'lg'
    expect(gatePremiumPrefs(p, 'free')).toBe(p)
  })

  it('folds every premium field back to its free default when unentitled', () => {
    const d = defaultAppearance()
    const gated = gatePremiumPrefs(premiumPrefs(), 'free')
    expect(gated.canvasPattern).toBe(d.canvasPattern)
    expect(gated.canvasAurora).toBe(false)
    expect(gated.splashLoader).toBe(d.splashLoader)
    expect(gated.brandLogo).toBeNull()
  })

  it('does NOT mutate the source — the saved look survives a lapsed plan', () => {
    const p = premiumPrefs()
    gatePremiumPrefs(p, 'free')
    expect(p.canvasPattern).toBe('crosshatch')
    expect(p.canvasAurora).toBe(true)
    expect(p.splashLoader).toBe('orbit')
    expect(p.brandLogo).toBe('https://cdn.example.com/logo.png')
    // …and re-subscribing brings it straight back.
    expect(gatePremiumPrefs(p, 'sponsor')).toBe(p)
  })

  it('keeps free choices that happen to sit alongside premium ones', () => {
    const p = premiumPrefs()
    p.canvasPatternScale = 'xl'
    p.splashLoader = 'horizontal' // free loader + premium pattern
    const gated = gatePremiumPrefs(p, 'free')
    expect(gated.splashLoader).toBe('horizontal')
    expect(gated.canvasPatternScale).toBe('xl')
    expect(gated.canvasPattern).toBe('dots')
  })

  // The whole point of an ORDERED tier: a Supporter keeps everything their plan
  // buys while only the Sponsor-priced parts of the same theme fold back.
  it('gates per-tier, not all-or-nothing', () => {
    const p = defaultAppearance()
    p.canvasPattern = 'topo'        // Sponsor
    p.canvasAurora = true           // Supporter
    p.splashLoader = 'shimmer'      // Supporter
    p.widgetSurface = 'glass'       // Supporter
    p.widgetHover = 'glow'          // Sponsor

    const supporter = gatePremiumPrefs(p, 'supporter')
    expect(supporter.canvasAurora).toBe(true)
    expect(supporter.splashLoader).toBe('shimmer')
    expect(supporter.widgetSurface).toBe('glass')
    expect(supporter.canvasPattern).toBe('dots')      // folded: Sponsor
    expect(supporter.widgetHover).toBe('default')     // folded: Sponsor

    expect(gatePremiumPrefs(p, 'sponsor')).toBe(p)
  })

  // A gradient is someone's chosen COLOUR as much as it is an effect, so the
  // downgrade keeps the colour and drops only the gradient.
  it('flattens a gradient accent to its first stop rather than to the default palette', () => {
    const p = defaultAppearance()
    p.themes.light.accent = { type: 'customGradient', from: '#ff0044', to: '#0044ff', mid: null, angle: 135 }
    const gated = gatePremiumPrefs(p, 'free')
    expect(gated.themes.light.accent).toEqual({ type: 'custom', hex: '#ff0044' })
    // Supporter bought gradients; only the BUILDER is Sponsor, so it survives.
    expect(gatePremiumPrefs(p, 'supporter').themes.light.accent).toEqual(p.themes.light.accent)
    // …and the source is untouched either way.
    expect(p.themes.light.accent.type).toBe('customGradient')
  })

  it('folds RGB mode off below Sponsor without touching the saved pref', () => {
    const p = defaultAppearance()
    p.rgbMode = true
    expect(gatePremiumPrefs(p, 'free').rgbMode).toBe(false)
    expect(gatePremiumPrefs(p, 'supporter').rgbMode).toBe(false)
    expect(gatePremiumPrefs(p, 'sponsor')).toBe(p)
    expect(p.rgbMode).toBe(true)
  })
})

describe('sanitizePrefs — new structural fields', () => {
  it('defaults the canvas/loader fields when absent (older saved prefs)', () => {
    const d = defaultAppearance()
    const p = sanitizePrefs({ version: 1 })
    expect(p.canvasPattern).toBe(d.canvasPattern)
    expect(p.canvasPatternScale).toBe(d.canvasPatternScale)
    expect(p.canvasAurora).toBe(false)
    expect(p.rgbMode).toBe(false)
  })

  it('clamps unknown enum values instead of trusting them', () => {
    const p = sanitizePrefs({
      canvasPattern: 'hexagons',
      canvasPatternScale: 999,
      canvasAurora: 'yes',
      splashLoader: 'wormhole',
      logo: 'billboard'
    })
    expect(p.canvasPattern).toBe('dots')
    expect(p.canvasPatternScale).toBe('md')
    expect(p.canvasAurora).toBe(false)
    expect(p.splashLoader).toBe('rounded')
    expect(p.logo).toBe('short')
  })

  it('round-trips a fully premium look (import / theme install must not lose it)', () => {
    const p = sanitizePrefs({
      canvasPattern: 'noise',
      canvasPatternScale: 'lg',
      canvasAurora: true,
      splashLoader: 'shimmer',
      brandLogo: 'https://cdn.example.com/logo.png'
    })
    expect(p.canvasPattern).toBe('noise')
    expect(p.canvasPatternScale).toBe('lg')
    expect(p.canvasAurora).toBe(true)
    expect(p.splashLoader).toBe('shimmer')
    expect(p.brandLogo).toBe('https://cdn.example.com/logo.png')
  })
})
