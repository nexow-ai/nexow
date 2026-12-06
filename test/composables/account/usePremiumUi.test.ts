import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { usePremiumUi } from '~/composables/account/usePremiumUi'
import { PREMIUM_UI_PLANS } from '~/billing/entitlements'
import { setPremiumTier } from '~/billing/premiumTier'

// The component-facing view of the appearance entitlement. Its whole job is to
// keep the UI from doing equality checks on the tier: Sponsor is a SUPERSET of
// Supporter, so a Supporter-gated control must stay unlocked for a Sponsor.
const openAccountTab = vi.fn()
mockNuxtImport('useAccount', () => () => ({ openAccountTab }))

describe('usePremiumUi', () => {
  beforeEach(() => {
    openAccountTab.mockClear()
    setPremiumTier('free')
  })

  afterEach(() => {
    setPremiumTier('free')
  })

  it('reports no entitlement on a free account', () => {
    const { entitled, tier, has } = usePremiumUi()
    expect(entitled.value).toBe(false)
    expect(tier.value).toBe('free')
    expect(has('supporter')).toBe(false)
    expect(has('sponsor')).toBe(false)
    // 'free' is a tier every account reaches — controls gated on it are ungated.
    expect(has('free')).toBe(true)
  })

  it('tracks the live tier written by the billing layer', () => {
    const { entitled, tier } = usePremiumUi()

    setPremiumTier('supporter')
    expect(entitled.value).toBe(true)
    expect(tier.value).toBe('supporter')

    setPremiumTier('free')
    expect(entitled.value).toBe(false)
  })

  // The reason this composable exists: an ordered comparison, never `===`.
  it('lets a Sponsor through a Supporter gate, but not the reverse', () => {
    const { has } = usePremiumUi()

    setPremiumTier('supporter')
    expect(has('supporter')).toBe(true)
    expect(has('sponsor')).toBe(false)

    setPremiumTier('sponsor')
    expect(has('supporter')).toBe(true)
    expect(has('sponsor')).toBe(true)
  })

  // Every lock is a click target, so a lock is never a dead end.
  it('sends a locked control to the plans tab', () => {
    usePremiumUi().promptUpgrade()
    expect(openAccountTab).toHaveBeenCalledWith('plans')
  })

  it('exposes the plans that unlock premium appearance', () => {
    expect(usePremiumUi().plans).toBe(PREMIUM_UI_PLANS)
    expect([...usePremiumUi().plans]).toEqual(['supporter', 'sponsor'])
  })

  // Cosmetic gate, not a security boundary — but it must still be READ-ONLY to
  // the components, or a stray `tier.value = 'sponsor'` in a template would
  // "buy" the look.
  it('hands components a read-only tier', () => {
    const { tier } = usePremiumUi()
    // @ts-expect-error — readonly() by construction; the runtime warns and no-ops.
    tier.value = 'sponsor'
    expect(tier.value).toBe('free')
  })
})
