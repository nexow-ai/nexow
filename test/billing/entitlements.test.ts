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
import { hasPremiumUi, ENTITLED_SUBSCRIPTION_STATUSES, PREMIUM_UI_PLANS } from '~/billing/entitlements'
import {
  gatePremiumPrefs, usesPremiumAppearance, defaultAppearance, sanitizePrefs,
  isPremiumCanvasPattern, isPremiumSplashLoader, isPremiumLogo,
  CANVAS_PATTERNS, SPLASH_LOADERS, LOGOS
} from '~/composables/settings/useAppearance'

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
    expect(isPremiumLogo(d.logo)).toBe(false)
    expect(usesPremiumAppearance(d)).toBe(false)
  })

  it('classifies every canvas pattern, loader and logo mode', () => {
    // Guards against a new enum value silently landing on the wrong side.
    expect(Object.keys(CANVAS_PATTERNS).filter(k => isPremiumCanvasPattern(k as never)).sort())
      .toEqual(['crosshatch', 'grid', 'lines', 'noise'])
    expect(Object.keys(SPLASH_LOADERS).filter(k => isPremiumSplashLoader(k as never)).sort())
      .toEqual(['orbit', 'pulse', 'shimmer'])
    expect(Object.keys(LOGOS).filter(k => isPremiumLogo(k as never))).toEqual(['account'])
  })
})

describe('gatePremiumPrefs', () => {
  function premiumPrefs() {
    const p = defaultAppearance()
    p.canvasPattern = 'crosshatch'
    p.canvasAurora = true
    p.splashLoader = 'orbit'
    p.logo = 'account'
    return p
  }

  it('is the identity for an entitled account', () => {
    const p = premiumPrefs()
    expect(gatePremiumPrefs(p, true)).toBe(p)
  })

  it('returns the same object untouched when nothing premium is asked for', () => {
    const p = defaultAppearance()
    p.radius = 'lg'
    expect(gatePremiumPrefs(p, false)).toBe(p)
  })

  it('folds every premium field back to its free default when unentitled', () => {
    const d = defaultAppearance()
    const gated = gatePremiumPrefs(premiumPrefs(), false)
    expect(gated.canvasPattern).toBe(d.canvasPattern)
    expect(gated.canvasAurora).toBe(false)
    expect(gated.splashLoader).toBe(d.splashLoader)
    expect(gated.logo).toBe(d.logo)
  })

  it('does NOT mutate the source — the saved look survives a lapsed plan', () => {
    const p = premiumPrefs()
    gatePremiumPrefs(p, false)
    expect(p.canvasPattern).toBe('crosshatch')
    expect(p.canvasAurora).toBe(true)
    expect(p.splashLoader).toBe('orbit')
    expect(p.logo).toBe('account')
    // …and re-subscribing brings it straight back.
    expect(gatePremiumPrefs(p, true)).toBe(p)
  })

  it('keeps free choices that happen to sit alongside premium ones', () => {
    const p = premiumPrefs()
    p.canvasPatternScale = 'xl'
    p.splashLoader = 'horizontal' // free loader + premium pattern
    const gated = gatePremiumPrefs(p, false)
    expect(gated.splashLoader).toBe('horizontal')
    expect(gated.canvasPatternScale).toBe('xl')
    expect(gated.canvasPattern).toBe('dots')
  })
})

describe('sanitizePrefs — new structural fields', () => {
  it('defaults the canvas/loader fields when absent (older saved prefs)', () => {
    const d = defaultAppearance()
    const p = sanitizePrefs({ version: 1 })
    expect(p.canvasPattern).toBe(d.canvasPattern)
    expect(p.canvasPatternScale).toBe(d.canvasPatternScale)
    expect(p.canvasAurora).toBe(false)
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
      logo: 'account'
    })
    expect(p.canvasPattern).toBe('noise')
    expect(p.canvasPatternScale).toBe('lg')
    expect(p.canvasAurora).toBe(true)
    expect(p.splashLoader).toBe('shimmer')
    expect(p.logo).toBe('account')
  })
})
