// The global badge modal: the celebration when a tier lands, and the friendly
// detail view when a badge is tapped anywhere (strip, showcase, timeline, wall).
//
// Badges now pay REAL credits, so what this pins is that the money is legible
// from every entrance: a celebration says what it just paid, and a plain detail
// look — the same modal opened from a badge the user has NOT earned — still
// prices every bar, because "what is this worth" is the question that makes
// someone go and earn it.

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount } from '@vue/test-utils'
import BadgeModal from '~/components/account/BadgeModal.vue'
import { useBadgeModal } from '~/composables/account/useBadgeModal'
import {
  LEGENDARY_REWARD_CREDITS,
  RARE_REWARD_CREDITS,
  TIER_REWARD_CREDITS
} from '~/utils/reputation'

enableAutoUnmount(afterEach)

function badges() {
  return useBadgeModal()
}

beforeEach(() => {
  useState('nexow-badge-modal-queue', () => []).value = []
  useState('nexow-badge-modal-open', () => false).value = false
})

/** The modal is teleported by UiModal — assert against the document, not the wrapper. */
function bodyText(): string {
  return document.body.textContent ?? ''
}

function rewardRows(): string[] {
  const ladder = document.querySelector('[data-testid="badge-reward-ladder"]')
  return [...(ladder?.querySelectorAll('li') ?? [])].map((li) => li.textContent?.replace(/\s+/g, ' ').trim() ?? '')
}

describe('AccountBadgeModal — credit rewards', () => {
  it('a celebration says what the unlock just paid', async () => {
    await mountSuspended(BadgeModal)
    badges().enqueueUnlocks([{
      id: 'storyteller',
      icon: 'i-lucide-square-pen',
      tier: 2,
      celebrating: true,
      credits: TIER_REWARD_CREDITS[1]
    }])
    await nextTick()
    await nextTick()

    expect(document.querySelector('[data-testid="badge-reward"]')?.textContent).toContain('+10,000 credits')
    expect(bodyText()).toContain('added to your credit balance')
  })

  it('prices every bar of a tiered badge, marking the ones already cleared', async () => {
    await mountSuspended(BadgeModal)
    badges().showDetail({
      id: 'storyteller',
      icon: 'i-lucide-square-pen',
      tier: 1,
      celebrating: false,
      tiers: [1, 10, 50]
    })
    await nextTick()
    await nextTick()

    const rows = rewardRows()
    expect(rows).toHaveLength(3)
    expect(rows[0]).toContain('+2,500 credits')
    expect(rows[1]).toContain('+10,000 credits')
    expect(rows[2]).toContain('+40,000 credits')
  })

  it('prices a LOCKED badge too — the detail view is how someone decides to chase it', async () => {
    await mountSuspended(BadgeModal)
    badges().showDetail({
      id: 'automator',
      icon: 'i-lucide-bot',
      tier: 0,
      celebrating: false,
      tiers: [1, 3, 10]
    })
    await nextTick()
    await nextTick()

    expect(rewardRows()).toHaveLength(3)
    expect(rewardRows()[0]).toContain('+2,500 credits')
    // Nothing was just paid, so no celebration pill.
    expect(document.querySelector('[data-testid="badge-reward"]')).toBeNull()
  })

  it('shows a medal as ONE bar at the medal price, not a three-tier ladder', async () => {
    await mountSuspended(BadgeModal)
    badges().showDetail({ id: 'oracle', icon: 'i-lucide-scroll-text', tier: 3, rare: true, celebrating: false, threshold: 500 })
    await nextTick()
    await nextTick()

    const rare = rewardRows()
    expect(rare).toHaveLength(1)
    expect(rare[0]).toContain(`+${RARE_REWARD_CREDITS.toLocaleString()} credits`)

    badges().dismissAll()
    badges().showDetail({ id: 'immortal', icon: 'i-lucide-hourglass', tier: 3, legendary: true, celebrating: false, threshold: 1000 })
    await nextTick()
    await nextTick()

    const legend = rewardRows()
    expect(legend).toHaveLength(1)
    expect(legend[0]).toContain(`+${LEGENDARY_REWARD_CREDITS.toLocaleString()} credits`)
  })
})
