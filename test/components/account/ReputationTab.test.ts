// AccountReputationTab (the Reputation panel's body): gathers the signed-in user's stats and renders points,
// level and the tiered badge wall (earned + locked with progress).

import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { nextTick } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount } from '@vue/test-utils'
import ReputationTab from '~/components/account/ReputationTab.vue'
import { useReputationPanel } from '~/composables/ui-chrome/useReputationPanel'
import { ACHIEVEMENTS } from '~/utils/reputation'
import { __resetBadgeRewardsForTests } from '~/composables/account/useBadgeRewards'

enableAutoUnmount(afterEach)

const { authMock, state } = vi.hoisted(() => ({
  authMock: {
    isAuthenticated: { value: true },
    userId: { value: 'uid-1' as string | null },
    profile: { value: null as Record<string, unknown> | null }
  },
  state: {
    dataByTable: {} as Record<string, unknown[]>,
    countByTable: {} as Record<string, number>
  }
}))

function chain(table: string) {
  const result = () => Promise.resolve({
    data: state.dataByTable[table] ?? [],
    count: state.countByTable[table] ?? 0,
    error: null
  })
  const links: Record<string, unknown> = {
    eq: () => links,
    neq: () => links,
    or: () => links,
    limit: () => links,
    then: (...args: Parameters<Promise<unknown>['then']>) => result().then(...args)
  }
  return links
}

const client = {
  from: vi.fn((table: string) => ({ select: () => chain(table) }))
}

mockNuxtImport('useSupabaseClient', () => () => client)
// The badge reward claim + balance refresh go through $fetch; keep them off the network.
vi.stubGlobal('$fetch', vi.fn(async () => ({ granted: [], total: 0, balance: 0, available: 0 })))
mockNuxtImport('useAuth', () => () => authMock)
mockNuxtImport('useSupabaseUser', () => () => ({
  value: { created_at: new Date(Date.now() - 40 * 86_400_000).toISOString() }
}))

describe('AccountReputationTab', () => {
  beforeEach(() => {
    state.dataByTable = {}
    state.countByTable = {}
    vi.clearAllMocks()
    __resetBadgeRewardsForTests()
    // The shelf is shared state (`?reputation=history` reads it back), so it
    // survives between tests unless it is put back.
    useReputationPanel().reputationTab.value = 'badges'
  })

  it('renders points, level and the tiered badge wall', async () => {
    // 10 posts (storyteller silver) carrying 12 likes (crowd pleaser bronze).
    state.dataByTable.profile_posts = Array.from({ length: 10 }, (_, i) => ({
      like_count: i === 0 ? 12 : 0,
      comment_count: 0
    }))
    state.dataByTable.marketplace_assets = [{ install_count: 20 }]
    state.countByTable.profile_follows = 6
    state.countByTable.profile_friends = 4
    state.countByTable.profile_post_comments = 15
    state.countByTable.profile_boards = 2
    state.countByTable.widget_app_deployments = 0

    const wrapper = await mountSuspended(ReputationTab)
    // Stats load spans supabase mocks + an IndexedDB library read — poll.
    await vi.waitFor(() => expect(wrapper.text()).toContain('Badges'))
    await nextTick()

    const text = wrapper.text()
    // A locked badge advertises what its next tier pays (Automator: 0 backends → bronze).
    expect(text).toContain('+2,500 credits')
    // Weighted activity + tier bonuses land as a concrete score.
    expect(text).toContain('Reputation')
    expect(text).toMatch(/\d/)
    expect(text).toContain('Badges')
    // Earned and locked badges both render.
    expect(text).toContain('Storyteller')
    expect(text).toContain('Crowd pleaser')
    expect(text).toContain('Automator')
    // Locked automator shows progress toward its first tier.
    expect(text).toContain('0/1')
    // Pioneer (40-day-old account) is earned at silver.
    expect(text).toContain('Pioneer')
    // Every achievement in the registry is accounted for, some earned. Derived
    // from ACHIEVEMENTS rather than hardcoded, so adding one (friend-tag badges,
    // say) doesn't mean hand-editing a number here.
    expect(text).toMatch(new RegExp(`\\d+/${ACHIEVEMENTS.length} earned`))
  })

  it('keeps the unlock log on a shelf of its own', async () => {
    state.dataByTable.profile_posts = []
    const wrapper = await mountSuspended(ReputationTab)
    await vi.waitFor(() => expect(wrapper.text()).toContain('Badges'))

    // The log used to sit under the whole wall, where nobody who had not already
    // scrolled ~20 badge cards knew it existed. It is a shelf now.
    expect(wrapper.text()).not.toContain('Achievement history')
    await wrapper.find('button[aria-label="History"]').trigger('click')
    await nextTick()
    expect(wrapper.text()).toContain('Achievement history')
    // The score stays pinned above the shelves — it is why the panel is open.
    expect(wrapper.text()).toContain('Reputation')
    expect(useReputationPanel().reputationTab.value).toBe('history')
  })
})
