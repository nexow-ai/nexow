// The compact reputation strip at the top of Community → You. It is a summary AND
// a set of shortcuts, so the things it promises are: never render at all before the
// summary exists (an empty chrome row above the profile is worse than no row), show
// the score and the level medallion, say something when nothing has been earned
// yet, and route two different taps to two different places — the strip chrome
// opens Account → Reputation, an individual badge opens the detail modal for THAT
// badge. Prestige medals sort ahead of tiered badges so the rarest thing you own is
// the first thing anyone sees.
//
// useReputation is mocked: it fans out across Supabase and IndexedDB and has its
// own suite. What is under test here is the strip's reading of a summary.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import ReputationStrip from '~/components/account/ReputationStrip.vue'
import { clearNoticeEvents, getNoticeEvents, putNoticeEvents } from '~/account/noticeDb'
import { __resetNoticeHistory } from '~/composables/ui-chrome/useNoticeHistory'
import type { AchievementState, PrestigeState, ReputationSummary } from '~/utils/reputation'
import type { BadgeModalItem } from '~/composables/account/useBadgeModal'
import type { AccountPanelTab } from '~/composables/ui-chrome/useAccount'

const { refs, spies } = vi.hoisted(() => ({
  refs: {
    summary: null as ReputationSummary | null,
    authed: true
  },
  spies: {
    load: vi.fn(async () => {}),
    openAccountTab: vi.fn((_tab: AccountPanelTab) => {}),
    showDetail: vi.fn((_item: BadgeModalItem) => {})
  }
}))

const summaryRef = ref<ReputationSummary | null>(null)
const authedRef = ref(true)

mockNuxtImport('useAuth', () => () => ({
  isAuthenticated: authedRef,
  userId: ref('uid-1' as string | null)
}))

mockNuxtImport('useReputation', () => () => ({
  summary: summaryRef,
  load: spies.load
}))

mockNuxtImport('useAccount', () => () => ({
  openAccountTab: (tab: AccountPanelTab) => spies.openAccountTab(tab)
}))

mockNuxtImport('useBadgeModal', () => () => ({
  showDetail: (item: BadgeModalItem) => spies.showDetail(item)
}))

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

/** Aria-labels of the badge tap targets (the strip chrome carries no tap hint). */
function badgeLabels(wrapper: VueWrapper): string[] {
  return wrapper.findAll('button')
    .map((b) => b.attributes('aria-label') ?? '')
    .filter((label) => label.includes('Tap for details'))
}

const mount = (props: { inline?: boolean } = {}) => mountSuspended(ReputationStrip, { props })

/** The strip reads unlock dates through IndexedDB after mount. */
async function settle() {
  for (let i = 0; i < 30; i++) {
    await getNoticeEvents()
    await nextTick()
  }
}

beforeEach(async () => {
  summaryRef.value = refs.summary
  authedRef.value = refs.authed
  __resetNoticeHistory()
  await clearNoticeEvents()
  vi.clearAllMocks()
})

afterEach(async () => {
  __resetNoticeHistory()
  await clearNoticeEvents()
})

describe('CommunityReputationStrip — before there is anything to show', () => {
  it('renders nothing at all until the summary has loaded', async () => {
    const wrapper = await mount()
    expect(wrapper.find('button').exists()).toBe(false)
    expect(wrapper.text()).toBe('')
  })

  it('asks for the summary once the visitor is signed in', async () => {
    await mount()
    expect(spies.load).toHaveBeenCalled()
  })

  it('does not fetch a reputation for a signed-out visitor', async () => {
    authedRef.value = false
    await mount()
    expect(spies.load).not.toHaveBeenCalled()
  })
})

describe('CommunityReputationStrip — the summary line', () => {
  it('shows the formatted score and the level medallion', async () => {
    summaryRef.value = summary({ points: 12_500, level: { id: 'platinum', min: 5000 } })
    const wrapper = await mount()
    expect(wrapper.text()).toContain('12,500')
    expect(wrapper.text()).toContain('pts')
    // The LEVEL — not a badge tier — colours the leading hexagon.
    expect(wrapper.find('.hex').classes()).toContain('hex--platinum')
  })

  it('nudges an account that has not earned anything yet', async () => {
    summaryRef.value = summary({ points: 40, achievements: [achievement({ id: 'storyteller' })] })
    const wrapper = await mount()
    expect(wrapper.text()).toContain('Earn your first badge')
    // Only the level medallion is drawn — a locked badge is not a trophy.
    expect(wrapper.findAll('.hex')).toHaveLength(1)
  })

  it('opens Account → Reputation from the strip chrome', async () => {
    summaryRef.value = summary({ points: 10 })
    const wrapper = await mount()
    const buttons = wrapper.findAll('button')
    // Both the score row and the trailing chevron lead to the same wall.
    expect(buttons).toHaveLength(2)
    await buttons[0]!.trigger('click')
    await buttons[1]!.trigger('click')
    expect(spies.openAccountTab).toHaveBeenCalledTimes(2)
    expect(spies.openAccountTab).toHaveBeenNthCalledWith(1, 'reputation')
    expect(spies.openAccountTab).toHaveBeenNthCalledWith(2, 'reputation')
    expect(spies.showDetail).not.toHaveBeenCalled()
  })

  it('hands the chrome taps to the host when it hosts the wall itself', async () => {
    // Community → You shows the badges section in-tab; jumping to the Account
    // panel from there would be a worse answer than the one already on screen.
    summaryRef.value = summary({ points: 10 })
    const wrapper = await mount({ inline: true })
    const buttons = wrapper.findAll('button')
    await buttons[0]!.trigger('click')
    await buttons[1]!.trigger('click')

    expect(wrapper.emitted('openWall')).toHaveLength(2)
    expect(spies.openAccountTab).not.toHaveBeenCalled()
    // With its own name: "Badges" is the tab it opens and "See all badges" is the
    // badge modal's way OUT of Community — neither can be reused here.
    expect(buttons[0]!.attributes('aria-label')).toBe('Open your badges')
  })
})

describe('CommunityReputationStrip — the badge row', () => {
  it('shows earned badges only, rarest first, skinned by tier', async () => {
    summaryRef.value = summary({
      points: 900,
      achievements: [
        achievement({ id: 'storyteller', tier: 2, value: 12 }),
        achievement({ id: 'magnet', tier: 0, value: 1 }),
        achievement({ id: 'curator', tier: 1, value: 2 })
      ],
      rare: [medal({ id: 'oracle', earned: true }), medal({ id: 'pantheon' })],
      legendary: [medal({ id: 'immortal', icon: 'i-lucide-hourglass', earned: true })]
    })
    const wrapper = await mount()

    // Level medallion + legendary + rare + the two earned tiers. The locked
    // badge and the unearned medal are absent, not greyed out.
    const skins = wrapper.findAll('.hex').map((h) => h.classes().find((c) => c.startsWith('hex--')))
    expect(skins).toEqual(['hex--bronze', 'hex--legend', 'hex--rare', 'hex--silver', 'hex--bronze'])

    expect(wrapper.text()).not.toContain('Earn your first badge')

    // Every badge is a labelled tap target, in the same order.
    const labels = badgeLabels(wrapper)
    expect(labels).toHaveLength(4)
    expect(labels[0]).toContain('Immortal')
    expect(labels[1]).toContain('Oracle')
    expect(labels[2]).toContain('Storyteller')
    expect(labels[3]).toContain('Curator')
  })

  it('opens the detail modal for the badge that was tapped, not the wall', async () => {
    summaryRef.value = summary({
      achievements: [
        achievement({ id: 'storyteller', tier: 2, value: 12, nextThreshold: 50, progress: 0.25 })
      ]
    })
    const wrapper = await mount()
    const badge = wrapper.findAll('button')
      .find((b) => (b.attributes('aria-label') ?? '').includes('Tap for details'))
    expect(badge).toBeTruthy()
    await badge!.trigger('click')

    expect(spies.openAccountTab).not.toHaveBeenCalled()
    expect(spies.showDetail).toHaveBeenCalledTimes(1)
    expect(spies.showDetail).toHaveBeenCalledWith({
      id: 'storyteller',
      icon: 'i-lucide-square-pen',
      tier: 2,
      celebrating: false,
      value: 12,
      progress: 0.25,
      nextThreshold: 50,
      tiers: [1, 10, 50]
    })
  })

  it('dates the badge it opens from the unlock log', async () => {
    const at = Date.now() - 4 * 86_400_000
    await putNoticeEvents([{
      id: 'n1',
      at,
      level: 'success',
      kind: 'achievement',
      source: 'reputation',
      title: 'Badge unlocked',
      meta: { badge: 'storyteller', tier: 1 }
    }])
    summaryRef.value = summary({
      achievements: [achievement({ id: 'storyteller', tier: 1, value: 4 })]
    })
    const wrapper = await mount()
    await settle()

    await wrapper.findAll('button')
      .find((b) => (b.attributes('aria-label') ?? '').includes('Tap for details'))!
      .trigger('click')

    // The modal can say "since when" because the strip carried the date along.
    expect(spies.showDetail).toHaveBeenCalledWith(expect.objectContaining({
      id: 'storyteller',
      earnedAt: at
    }))
  })

  it('opens prestige medals at max tier, flagged as rare or legendary', async () => {
    summaryRef.value = summary({
      rare: [medal({ id: 'oracle', earned: true, value: 512, progress: 1, threshold: 500 })],
      legendary: [medal({
        id: 'immortal',
        icon: 'i-lucide-hourglass',
        stat: 'accountAgeDays',
        earned: true,
        value: 1200,
        progress: 1,
        threshold: 1000
      })]
    })
    const wrapper = await mount()
    const badges = wrapper.findAll('button')
      .filter((b) => (b.attributes('aria-label') ?? '').includes('Tap for details'))
    expect(badges).toHaveLength(2)

    await badges[0]!.trigger('click')
    expect(spies.showDetail).toHaveBeenLastCalledWith(expect.objectContaining({
      id: 'immortal',
      tier: 3,
      legendary: true,
      rare: false,
      celebrating: false,
      threshold: 1000
    }))

    await badges[1]!.trigger('click')
    expect(spies.showDetail).toHaveBeenLastCalledWith(expect.objectContaining({
      id: 'oracle',
      tier: 3,
      rare: true,
      legendary: false,
      value: 512
    }))
  })
})
