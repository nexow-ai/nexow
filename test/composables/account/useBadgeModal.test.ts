// @vitest-environment node
// Badge unlock queue helpers: TierUnlock → modal item mapping for celebrations.
import { describe, it, expect } from 'vitest'
import { unlockToModalItem } from '~/composables/account/useBadgeModal'

describe('unlockToModalItem', () => {
  it('maps a tiered unlock and attaches thresholds from the achievement def', () => {
    const item = unlockToModalItem({ id: 'architect', icon: 'i-lucide-blocks', tier: 2 })
    expect(item.celebrating).toBe(true)
    expect(item.tier).toBe(2)
    expect(item.tiers).toEqual([1, 10, 50])
    expect(item.rare).toBeFalsy()
    expect(item.legendary).toBeFalsy()
  })

  it('marks rare and legendary prestige unlocks', () => {
    const rare = unlockToModalItem({ id: 'oracle', icon: 'i-lucide-scroll-text', tier: 3, rare: true })
    expect(rare.rare).toBe(true)
    expect(rare.threshold).toBe(500)

    const legend = unlockToModalItem({
      id: 'folkHero',
      icon: 'i-lucide-crown',
      tier: 3,
      legendary: true
    })
    expect(legend.legendary).toBe(true)
    expect(legend.threshold).toBe(10_000)
  })
})
