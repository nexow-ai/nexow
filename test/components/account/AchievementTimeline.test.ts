// Account → Reputation's unlock log. The badge wall says WHAT you own; this says
// WHEN you got it, and it is built from notice history rows rather than from the
// summary — which is the whole reason it can be empty while the wall is full. The
// promises worth holding it to: read the durable log back and group it by calendar
// day newest-first, say the right thing when there is nothing to show (nothing yet
// vs. "your badges predate this log"), ignore every notice that is not an unlock,
// open the detail modal for the row that was tapped even when the badge has since
// vanished from the summary, and tease exactly ONE closest unfinished badge.
//
// The history goes through the real store (fake-indexeddb), like NoticesTab's suite.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { TIER_REWARD_CREDITS } from '~/utils/reputation'
import { nextTick } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import AchievementTimeline from '~/components/account/AchievementTimeline.vue'
import { clearNoticeEvents, getNoticeEvents, putNoticeEvents, type NoticeEvent } from '~/account/noticeDb'
import { __resetNoticeHistory } from '~/composables/ui-chrome/useNoticeHistory'
import type { AchievementState, PrestigeState, ReputationSummary } from '~/utils/reputation'
import type { BadgeModalItem } from '~/composables/account/useBadgeModal'

const DAY_MS = 86_400_000

const { spies } = vi.hoisted(() => ({
  spies: { showDetail: vi.fn((_item: BadgeModalItem) => {}) }
}))

mockNuxtImport('useBadgeModal', () => () => ({
  showDetail: (item: BadgeModalItem) => spies.showDetail(item)
}))

function unlock(over: Partial<NoticeEvent> & { id: string, meta: NoticeEvent['meta'] }): NoticeEvent {
  return {
    at: Date.now(),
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
    nextThreshold: null,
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
  mountSuspended(AchievementTimeline, { props: { summary: summary(over) } })

/** The component loads its history through IndexedDB after mount. */
async function settle() {
  for (let i = 0; i < 30; i++) {
    await getNoticeEvents()
    await nextTick()
  }
}

beforeEach(async () => {
  __resetNoticeHistory()
  await clearNoticeEvents()
  vi.clearAllMocks()
})

afterEach(async () => {
  __resetNoticeHistory()
  await clearNoticeEvents()
})

describe('AccountAchievementTimeline — when the log is empty', () => {
  it('says the log is waiting for a first unlock', async () => {
    const wrapper = await mount()
    await settle()
    expect(wrapper.text()).toContain('Achievement history')
    expect(wrapper.text()).toContain('Your unlocks will line up here')
    expect(wrapper.findAll('.timeline-row')).toHaveLength(0)
    // No "N unlocks" counter when there is nothing to count.
    expect(wrapper.text()).not.toMatch(/\d+\s+unlocks/)
  })

  it('explains an empty log to an account that already has badges', async () => {
    // The wall is full but the log started later — the difference has to be said
    // out loud, or the empty state reads as lost history.
    const wrapper = await mount({ earnedCount: 4, rareEarned: 1, legendaryEarned: 0 })
    await settle()
    expect(wrapper.text()).toContain('Badges you already had before this log started')
    expect(wrapper.text()).not.toContain('Your unlocks will line up here')
  })

  it('ignores notices that are not unlocks', async () => {
    await putNoticeEvents([
      { id: 'n1', at: Date.now(), level: 'info', kind: 'tip', source: 'tips', title: 'Try groups' },
      { id: 'n2', at: Date.now(), level: 'error', kind: 'error', source: 'sync', title: 'Save failed' },
      // An achievement row with no badge id is malformed — it must not blank the list.
      unlock({ id: 'n3', meta: { tier: 1 } })
    ])
    const wrapper = await mount()
    await settle()
    expect(wrapper.findAll('.timeline-row')).toHaveLength(0)
    expect(wrapper.text()).toContain('Your unlocks will line up here')
  })
})

describe('AccountAchievementTimeline — the log', () => {
  it('groups unlocks by calendar day, newest first, with tier and title', async () => {
    // Anchor to local noon — not `Date.now()` — so "3 hours ago" cannot fall into
    // yesterday when CI runs in the first hours of the UTC day.
    const noon = new Date()
    noon.setHours(12, 0, 0, 0)
    const today = noon.getTime()
    await putNoticeEvents([
      unlock({ id: 'u1', at: today - 60_000, meta: { badge: 'storyteller', tier: 2 } }),
      unlock({ id: 'u2', at: today - 3 * 3_600_000, meta: { badge: 'curator', tier: 1 } }),
      unlock({ id: 'u3', at: today - DAY_MS, meta: { badge: 'oracle', tier: 3, rare: true } })
    ])
    const wrapper = await mount()
    await settle()

    expect(wrapper.text()).toContain('3 unlocks')
    const days = wrapper.findAll('.timeline-day')
    expect(days).toHaveLength(2)
    expect(days[0]!.text()).toContain('Today')
    expect(days[1]!.text()).toContain('Yesterday')

    // Newest first inside the day, too.
    const todayRows = days[0]!.findAll('.timeline-row')
    expect(todayRows).toHaveLength(2)
    expect(todayRows[0]!.text()).toContain('Storyteller')
    expect(todayRows[0]!.text()).toContain('Silver')
    expect(todayRows[1]!.text()).toContain('Curator')
    expect(todayRows[1]!.text()).toContain('Bronze')

    // Prestige is labelled by rarity, not by tier number.
    expect(days[1]!.text()).toContain('Oracle')
    expect(days[1]!.text()).toContain('Rare')
  })

  it('dates older groups instead of calling everything Today', async () => {
    const then = Date.now() - 5 * DAY_MS
    await putNoticeEvents([unlock({ id: 'u1', at: then, meta: { badge: 'magnet', tier: 1 } })])
    const wrapper = await mount()
    await settle()

    const heading = wrapper.find('.timeline-day p').text()
    expect(heading).not.toBe('Today')
    expect(heading).not.toBe('Yesterday')
    expect(heading).toContain(String(new Date(then).getFullYear()))
  })

  it('skins the dot and the medallion by what was unlocked', async () => {
    const now = Date.now()
    await putNoticeEvents([
      unlock({ id: 'u1', at: now, meta: { badge: 'immortal', tier: 3, legendary: true } }),
      unlock({ id: 'u2', at: now - 1000, meta: { badge: 'oracle', tier: 3, rare: true } }),
      unlock({ id: 'u3', at: now - 2000, meta: { badge: 'storyteller', tier: 3 } })
    ])
    const wrapper = await mount()
    await settle()

    expect(wrapper.findAll('.timeline-dot').map((d) => d.classes().find((c) => c.startsWith('dot--'))))
      .toEqual(['dot--legend', 'dot--rare', 'dot--gold'])
    expect(wrapper.findAll('.timeline-hex .hex').map((h) => h.classes().find((c) => c.startsWith('hex--'))))
      .toEqual(['hex--legend', 'hex--rare', 'hex--gold'])
    expect(wrapper.text()).toContain('Legend')
  })

  it('labels each row for a screen reader with badge, tier and the tap hint', async () => {
    await putNoticeEvents([unlock({ id: 'u1', meta: { badge: 'curator', tier: 1 } })])
    const wrapper = await mount()
    await settle()
    const label = wrapper.find('.timeline-row button').attributes('aria-label') ?? ''
    expect(label).toContain('Curator')
    expect(label).toContain('Bronze')
    expect(label).toContain('Tap for details')
  })
})

describe('AccountAchievementTimeline — opening a row', () => {
  it('opens the live badge state at the tier that was unlocked', async () => {
    await putNoticeEvents([unlock({ id: 'u1', meta: { badge: 'storyteller', tier: 2 } })])
    const wrapper = await mount({
      achievements: [
        achievement({ id: 'storyteller', tier: 3, value: 60, nextThreshold: null, progress: 1 })
      ]
    })
    await settle()

    await wrapper.find('.timeline-row button').trigger('click')
    expect(spies.showDetail).toHaveBeenCalledTimes(1)
    // The row is a moment in time: tier 2, even though the badge is gold today.
    expect(spies.showDetail).toHaveBeenCalledWith({
      id: 'storyteller',
      icon: 'i-lucide-square-pen',
      tier: 2,
      celebrating: false,
      value: 60,
      progress: 1,
      nextThreshold: null,
      tiers: [1, 10, 50]
    })
  })

  it('opens a prestige medal with its rarity flag', async () => {
    await putNoticeEvents([unlock({ id: 'u1', meta: { badge: 'oracle', tier: 3, rare: true } })])
    const wrapper = await mount({
      rare: [medal({ id: 'oracle', earned: true, value: 640, progress: 1 })]
    })
    await settle()

    await wrapper.find('.timeline-row button').trigger('click')
    expect(spies.showDetail).toHaveBeenCalledWith(expect.objectContaining({
      id: 'oracle',
      tier: 3,
      rare: true,
      legendary: false,
      value: 640
    }))
  })

  it('still opens a row whose badge is gone from the summary', async () => {
    // A retired or renamed badge must not turn a logged unlock into a dead row.
    await putNoticeEvents([unlock({ id: 'u1', meta: { badge: 'immortal', tier: 3, legendary: true } })])
    const wrapper = await mount()
    await settle()

    await wrapper.find('.timeline-row button').trigger('click')
    expect(spies.showDetail).toHaveBeenCalledWith({
      id: 'immortal',
      icon: 'i-lucide-hourglass',
      tier: 3,
      legendary: true,
      celebrating: false
    })
  })
})

describe('AccountAchievementTimeline — the "up next" tease', () => {
  it('teases the single closest unfinished badge with its progress', async () => {
    const wrapper = await mount({
      achievements: [
        achievement({ id: 'storyteller', tier: 1, value: 3, nextThreshold: 10, progress: 0.3 }),
        achievement({ id: 'magnet', icon: 'i-lucide-users', stat: 'followers', tiers: [5, 25, 100], tier: 1, value: 20, nextThreshold: 25, progress: 0.8 }),
        // Maxed badges are not "up next" — there is nothing left to chase.
        achievement({ id: 'curator', tier: 3, value: 20, nextThreshold: null, progress: 1 })
      ],
      rare: [medal({ id: 'oracle', value: 100, progress: 0.2 })]
    })
    await settle()

    const tease = wrapper.find('.upcoming')
    expect(tease.exists()).toBe(true)
    expect(tease.text()).toContain('Up next')
    // Closest by progress wins — one tease, not a wall of locked badges.
    expect(tease.text()).toContain('Magnet')
    expect(tease.text()).not.toContain('Storyteller')
    expect(tease.text()).toContain('20/25')
    expect(tease.find('.bg-primary\\/45').attributes('style')).toContain('width: 80%')
    // The tease is a locked medallion — it is not something you own yet.
    expect(tease.find('.hex').classes()).toContain('hex--locked')
  })

  it('opens the teased badge when tapped', async () => {
    const wrapper = await mount({
      achievements: [
        achievement({ id: 'magnet', icon: 'i-lucide-users', stat: 'followers', tiers: [5, 25, 100], tier: 1, value: 20, nextThreshold: 25, progress: 0.8 })
      ]
    })
    await settle()

    await wrapper.find('.upcoming').trigger('click')
    expect(spies.showDetail).toHaveBeenCalledWith(expect.objectContaining({
      id: 'magnet',
      tier: 1,
      value: 20,
      nextThreshold: 25,
      celebrating: false
    }))
  })

  it('can tease a prestige medal and opens it as prestige', async () => {
    const wrapper = await mount({
      achievements: [
        achievement({ id: 'storyteller', tier: 1, value: 3, nextThreshold: 10, progress: 0.3 })
      ],
      legendary: [medal({
        id: 'immortal',
        icon: 'i-lucide-hourglass',
        stat: 'accountAgeDays',
        threshold: 1000,
        value: 950,
        progress: 0.95
      })]
    })
    await settle()

    const tease = wrapper.find('.upcoming')
    expect(tease.text()).toContain('Immortal')
    expect(tease.text()).toContain('950/1,000')

    await tease.trigger('click')
    expect(spies.showDetail).toHaveBeenCalledWith(expect.objectContaining({
      id: 'immortal',
      legendary: true,
      rare: false,
      // Not earned yet — the modal must not show it as owned.
      tier: 0,
      threshold: 1000
    }))
  })

  it('shows no tease once everything is maxed out', async () => {
    const wrapper = await mount({
      achievements: [achievement({ id: 'storyteller', tier: 3, value: 60, nextThreshold: null, progress: 1 })],
      rare: [medal({ id: 'oracle', earned: true, value: 600, progress: 1 })],
      legendary: [medal({ id: 'immortal', earned: true, value: 1200, progress: 1 })]
    })
    await settle()
    expect(wrapper.find('.upcoming').exists()).toBe(false)
  })
})

describe('credit rewards', () => {
  it('says what each unlock paid, preferring the amount the notice recorded', async () => {
    await putNoticeEvents([
      unlock({ id: 'n1', at: Date.now(), meta: { badge: 'storyteller', tier: 2, credits: 10_000 } }), // a recorded amount wins, whatever the current tier price
      // A row from before unlocks carried credits still prices its tier.
      unlock({ id: 'n2', at: Date.now() - DAY_MS, meta: { badge: 'pioneer', tier: 1 } })
    ])
    const wrapper = await mountSuspended(AchievementTimeline, {
      props: { summary: summary({ achievements: [achievement({ id: 'storyteller', tier: 2 })] }) }
    })
    await settle()

    const chips = wrapper.findAll('[data-testid="timeline-reward"]').map((el) => el.text().trim())
    expect(chips).toEqual(['+10,000 credits', `+${TIER_REWARD_CREDITS[0].toLocaleString()} credits`])
  })

  it('prices the badge it teases next', async () => {
    const wrapper = await mountSuspended(AchievementTimeline, {
      props: {
        summary: summary({
          achievements: [achievement({ id: 'storyteller', tier: 1, value: 5, nextThreshold: 10, progress: 0.5 })]
        })
      }
    })
    await settle()

    // Silver is the bar in front of them, so silver's price is the carrot.
    expect(wrapper.find('[data-testid="upcoming-reward"]').text()).toContain(`+${TIER_REWARD_CREDITS[1].toLocaleString()} credits`)
  })
})
