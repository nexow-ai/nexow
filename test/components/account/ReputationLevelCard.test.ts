// The score header shared by the Reputation panel and Community → You. It is the
// one card both full badge surfaces show, which makes it the right place for the
// running total of credits the badges have paid — the answer to "what has this
// actually earned me" without opening a single badge.

import { describe, it, expect, afterEach, vi } from 'vitest'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount } from '@vue/test-utils'
import ReputationLevelCard from '~/components/account/ReputationLevelCard.vue'
import type { ReputationSummary } from '~/utils/reputation'

enableAutoUnmount(afterEach)

const { spies } = vi.hoisted(() => ({ spies: { openAccountTab: vi.fn((_tab: string) => {}) } }))

mockNuxtImport('useAccount', () => () => ({
  openAccountTab: (tab: string) => spies.openAccountTab(tab)
}))

function summary(over: Partial<ReputationSummary> = {}): ReputationSummary {
  return {
    points: 400,
    level: { id: 'silver', min: 250 },
    nextLevel: { id: 'gold', min: 1000 },
    levelProgress: 0.2,
    achievements: [],
    earnedTiers: 0,
    earnedCount: 0,
    rare: [],
    rareEarned: 0,
    legendary: [],
    legendaryEarned: 0,
    ...over
  }
}

describe('AccountReputationLevelCard — badge credits', () => {
  it('shows the running credit total and routes to the credit balance', async () => {
    const wrapper = await mountSuspended(ReputationLevelCard, {
      props: { summary: summary(), rewardsTotal: 52_500 }
    })

    const row = wrapper.find('[data-testid="badge-rewards-total"]')
    expect(row.text()).toContain('52,500 credits earned from badges')

    await row.find('button').trigger('click')
    expect(spies.openAccountTab).toHaveBeenCalledWith('usage')
  })

  it('says a claim is in flight rather than showing a bare zero', async () => {
    const wrapper = await mountSuspended(ReputationLevelCard, {
      props: { summary: summary(), rewardsTotal: 0, claimingRewards: true }
    })
    expect(wrapper.find('[data-testid="badge-rewards-total"]').text()).toContain('Adding your badge credits')
  })

  it('stays out of the way for an account whose badges have paid nothing', async () => {
    const wrapper = await mountSuspended(ReputationLevelCard, { props: { summary: summary() } })
    expect(wrapper.find('[data-testid="badge-rewards-total"]').exists()).toBe(false)
  })
})
