// The badge wall shared by the Reputation panel and Community → You. What it
// promises: every family on screen with honest earned counts, a card that says
// SINCE WHEN it was earned (and admits when the log is older than the badge),
// an expand-in-place detail that explains what it means / why it matters / how
// it was earned with the day each tier landed, and filters + search that narrow
// the wall without lying about the counts.
//
// The unlock dates come from the durable notice log through the real store
// (fake-indexeddb), like the timeline's suite — the dates are the feature, so
// they are not mocked away.

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import BadgeGrid from '~/components/account/BadgeGrid.vue'
import { clearNoticeEvents, getNoticeEvents, putNoticeEvents, type NoticeEvent } from '~/account/noticeDb'
import { __resetNoticeHistory } from '~/composables/ui-chrome/useNoticeHistory'
import type { AchievementState, PrestigeState, ReputationSummary } from '~/utils/reputation'

const DAY_MS = 86_400_000
const NOW = Date.now()

function dateLabel(at: number): string {
  return new Date(at).toLocaleDateString('en', { year: 'numeric', month: 'short', day: 'numeric' })
}

function unlock(over: Partial<NoticeEvent> & { id: string, meta: NoticeEvent['meta'] }): NoticeEvent {
  return {
    at: NOW,
    level: 'success',
    kind: 'achievement',
    source: 'reputation',
    title: 'Badge unlocked',
    ...over
  }
}

function achievement(over: Partial<AchievementState> & { id: string }): AchievementState {
  return {
    icon: 'i-lucide-square-pen',
    stat: 'posts',
    tiers: [1, 10, 50],
    value: 0,
    tier: 0,
    nextThreshold: 1,
    progress: 0,
    ...over
  }
}

function medal(over: Partial<PrestigeState> & { id: string }): PrestigeState {
  return {
    icon: 'i-lucide-scroll-text',
    stat: 'posts',
    threshold: 500,
    value: 0,
    earned: false,
    progress: 0,
    ...over
  }
}

function summary(over: Partial<ReputationSummary> = {}): ReputationSummary {
  return {
    points: 0,
    level: { id: 'bronze', min: 0 },
    nextLevel: { id: 'silver', min: 250 },
    levelProgress: 0,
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

const mount = (over: Partial<ReputationSummary> = {}) =>
  mountSuspended(BadgeGrid, { props: { summary: summary(over) } })

/** The grid loads its unlock dates through IndexedDB after mount. */
async function settle() {
  for (let i = 0; i < 30; i++) {
    await getNoticeEvents()
    await nextTick()
  }
}

/** The card face for a badge, found by the accessible name it starts with. */
function face(wrapper: VueWrapper, title: string) {
  return wrapper.findAll('button')
    .find((button) => (button.attributes('aria-label') ?? '').startsWith(`${title}.`))
}

beforeEach(async () => {
  __resetNoticeHistory()
  await clearNoticeEvents()
})

afterEach(async () => {
  __resetNoticeHistory()
  await clearNoticeEvents()
})

describe('AccountBadgeGrid — the wall', () => {
  it('draws every family with counts over the whole family', async () => {
    const wrapper = await mount({
      achievements: [
        achievement({ id: 'storyteller', tier: 2, value: 12, nextThreshold: 50, progress: 0.04 }),
        achievement({ id: 'automator', icon: 'i-lucide-bot', stat: 'backends', tiers: [1, 3, 10] })
      ],
      rare: [medal({ id: 'oracle', earned: true })],
      legendary: [medal({ id: 'immortal', icon: 'i-lucide-hourglass' })]
    })
    await settle()

    const text = wrapper.text()
    expect(text).toContain('Badges')
    expect(text).toContain('Rare')
    expect(text).toContain('Legendary')
    expect(text).toContain('Storyteller')
    expect(text).toContain('Oracle')
    expect(text).toContain('Immortal')
    // Counts are per family: one of two badges, one of one rare, none legendary.
    expect(text).toContain('1/2 earned')
    expect(text).toContain('1/1 earned')
    expect(text).toContain('0/1 earned')
  })

  it('says a locked badge how far off it is, and an earned one since when', async () => {
    await putNoticeEvents([
      unlock({ id: 'n1', at: NOW - 5 * DAY_MS, meta: { badge: 'storyteller', tier: 1 } })
    ])

    const wrapper = await mount({
      achievements: [
        achievement({ id: 'storyteller', tier: 1, value: 4, nextThreshold: 10, progress: 0.33 }),
        achievement({ id: 'automator', icon: 'i-lucide-bot', stat: 'backends', tiers: [1, 3, 10], value: 0, nextThreshold: 1 })
      ]
    })
    await settle()

    const text = wrapper.text()
    expect(text).toContain(`Since ${dateLabel(NOW - 5 * DAY_MS)}`)
    // Locked: progress toward the first tier, no date.
    expect(text).toContain('0/1')
  })

  it('admits when a badge is older than the unlock log', async () => {
    const wrapper = await mount({
      achievements: [achievement({ id: 'storyteller', tier: 3, value: 90, nextThreshold: null, progress: 1 })]
    })
    await settle()

    // Owned per the summary, undated per the log — that is "earned earlier",
    // never "not earned".
    expect(wrapper.text()).toContain('Earned before the badge log started')
    expect(wrapper.text()).not.toContain('Not earned yet')
  })

  it('leads with the most recently earned badge', async () => {
    await putNoticeEvents([
      unlock({ id: 'old', at: NOW - 30 * DAY_MS, meta: { badge: 'storyteller', tier: 1 } }),
      unlock({ id: 'new', at: NOW - 2 * DAY_MS, meta: { badge: 'curator', tier: 1 } })
    ])

    const wrapper = await mount({
      achievements: [
        achievement({ id: 'storyteller', tier: 1, value: 4, nextThreshold: 10, progress: 0.3 }),
        achievement({ id: 'curator', icon: 'i-lucide-layout-dashboard', stat: 'boards', tiers: [1, 5, 15], tier: 1, value: 2, nextThreshold: 5, progress: 0.25 }),
        achievement({ id: 'automator', icon: 'i-lucide-bot', stat: 'backends', tiers: [1, 3, 10], value: 0, nextThreshold: 1 })
      ]
    })
    await settle()

    const titles = wrapper.findAll('button')
      .map((button) => (button.attributes('aria-label') ?? '').split('.')[0])
      .filter((title) => ['Storyteller', 'Curator', 'Automator'].includes(title ?? ''))
    // Newest unlock first, then the older one, then whatever is still locked.
    expect(titles).toEqual(['Curator', 'Storyteller', 'Automator'])
  })
})

describe('AccountBadgeGrid — opening a badge', () => {
  it('expands in place with what it means, why it matters and when it landed', async () => {
    await putNoticeEvents([
      unlock({ id: 'bronze', at: NOW - 20 * DAY_MS, meta: { badge: 'storyteller', tier: 1 } }),
      unlock({ id: 'silver', at: NOW - 3 * DAY_MS, meta: { badge: 'storyteller', tier: 2 } })
    ])

    const wrapper = await mount({
      achievements: [achievement({ id: 'storyteller', tier: 2, value: 12, nextThreshold: 50, progress: 0.05 })]
    })
    await settle()

    // Closed: the face only, no prose.
    expect(wrapper.text()).not.toContain('What it means')

    const card = face(wrapper, 'Storyteller')
    expect(card).toBeTruthy()
    expect(card!.attributes('aria-expanded')).toBe('false')
    await card!.trigger('click')
    await nextTick()

    const text = wrapper.text()
    expect(text).toContain('What it means')
    expect(text).toContain('Why it matters')
    expect(text).toContain('How you earned it')
    // The ladder: each tier's bar, and the day the ones already cleared landed.
    expect(text).toContain('Tiers')
    expect(text).toContain('Reach 50')
    expect(text).toContain(dateLabel(NOW - 20 * DAY_MS))
    expect(text).toContain(dateLabel(NOW - 3 * DAY_MS))
    // Gold is still ahead.
    expect(text).toContain('Not earned yet')

    expect(face(wrapper, 'Storyteller')!.attributes('aria-expanded')).toBe('true')
    await face(wrapper, 'Storyteller')!.trigger('click')
    await nextTick()
    expect(wrapper.text()).not.toContain('What it means')
  })

  it('tells a locked badge how to earn it rather than how it was earned', async () => {
    const wrapper = await mount({
      achievements: [achievement({ id: 'automator', icon: 'i-lucide-bot', stat: 'backends', tiers: [1, 3, 10], value: 0, nextThreshold: 1 })]
    })
    await settle()

    await face(wrapper, 'Automator')!.trigger('click')
    await nextTick()

    expect(wrapper.text()).toContain('How to earn it')
    expect(wrapper.text()).not.toContain('How you earned it')
  })
})

describe('AccountBadgeGrid — narrowing the wall', () => {
  it('filters to earned and back to locked without touching the counts', async () => {
    const wrapper = await mount({
      achievements: [
        achievement({ id: 'storyteller', tier: 1, value: 4, nextThreshold: 10, progress: 0.3 }),
        achievement({ id: 'automator', icon: 'i-lucide-bot', stat: 'backends', tiers: [1, 3, 10], value: 0, nextThreshold: 1 })
      ]
    })
    await settle()

    const earnedTab = wrapper.findAll('button').find((b) => b.attributes('aria-label') === 'Earned')
    await earnedTab!.trigger('click')
    await nextTick()
    expect(wrapper.text()).toContain('Storyteller')
    expect(wrapper.text()).not.toContain('Automator')
    // The family count still describes the family, not the filtered view.
    expect(wrapper.text()).toContain('1/2 earned')

    const lockedTab = wrapper.findAll('button').find((b) => b.attributes('aria-label') === 'Locked')
    await lockedTab!.trigger('click')
    await nextTick()
    expect(wrapper.text()).toContain('Automator')
    expect(wrapper.text()).not.toContain('Storyteller')
  })

  it('searches by name and offers a way back when nothing matches', async () => {
    const wrapper = await mount({
      achievements: [
        achievement({ id: 'storyteller', tier: 1, value: 4, nextThreshold: 10, progress: 0.3 }),
        achievement({ id: 'automator', icon: 'i-lucide-bot', stat: 'backends', tiers: [1, 3, 10], value: 0, nextThreshold: 1 })
      ]
    })
    await settle()

    const search = wrapper.find('input')
    await search.setValue('autom')
    await nextTick()
    expect(wrapper.text()).toContain('Automator')
    expect(wrapper.text()).not.toContain('Storyteller')

    await search.setValue('nothing at all')
    await nextTick()
    expect(wrapper.text()).toContain('No badges match that.')

    const reset = wrapper.findAll('button').find((b) => b.text().includes('Show every badge'))
    await reset!.trigger('click')
    await nextTick()
    expect(wrapper.text()).toContain('Storyteller')
    expect(wrapper.text()).toContain('Automator')
  })
})

describe('credit rewards', () => {
  it('prices the next tier on a locked face and every rung of the ladder', async () => {
    const wrapper = await mount({ achievements: [achievement({ id: 'storyteller' })] })
    await settle()

    expect(wrapper.find('[data-testid="badge-next-reward"]').text()).toContain('+2,500 credits')

    await face(wrapper, 'Storyteller')!.trigger('click')
    await nextTick()
    const rungs = wrapper.findAll('[data-testid="ladder-reward"]').map((el) => el.text().trim())
    expect(rungs).toEqual(['+2,500 credits', '+10,000 credits', '+40,000 credits'])
    // Nothing earned yet: the reward line only says what the next bar pays.
    expect(wrapper.find('[data-testid="badge-reward-line"]').text()).toContain('+2,500 credits at the next tier')
  })

  it('tells a paid rung from one the ledger still owes when it knows the ledger', async () => {
    const rewards = new Map([
      ['storyteller:1', { id: 'storyteller', tier: 1, credits: 2500, at: NOW }]
    ])
    const wrapper = await mountSuspended(BadgeGrid, {
      props: {
        summary: summary({
          achievements: [achievement({ id: 'storyteller', tier: 2, value: 10, nextThreshold: 50, progress: 0 })]
        }),
        rewards
      }
    })
    await settle()
    await face(wrapper, 'Storyteller')!.trigger('click')
    await nextTick()

    const rungs = wrapper.findAll('[data-testid="ladder-reward"]')
    expect(rungs).toHaveLength(3)
    expect(rungs[0]!.attributes('title')).toBeUndefined() // bronze: paid
    expect(rungs[1]!.attributes('title')).toContain('pending') // silver: reached, not yet paid
    expect(rungs[2]!.attributes('title')).toBeUndefined() // gold: not reached
    // Earned-so-far counts only what the ledger actually paid.
    expect(wrapper.find('[data-testid="badge-reward-line"]').text()).toContain('+2,500 credits earned')
  })
})
