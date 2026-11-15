// AccountProfileSurface — the profile as every host renders it. These cover the
// visitor side (the public page and the panel peek share this exact path): the
// snapshot it fetches, the public tab set, and what a visitor must NOT get.

import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { nextTick } from 'vue'
import { mockNuxtImport, mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount } from '@vue/test-utils'
import ProfileSurface from '~/components/account/ProfileSurface.vue'

enableAutoUnmount(afterEach)

const { authMock, openAuthMock, state } = vi.hoisted(() => ({
  authMock: {
    isAuthenticated: { value: false },
    userId: { value: null as string | null },
    profile: { value: null as Record<string, unknown> | null }
  },
  openAuthMock: vi.fn(),
  state: {
    rpcCalls: [] as Array<{ name: string, args: unknown }>,
    /** count returned by every head-count select (the follows counts included). */
    followCount: 0,
    /** ms the snapshot endpoint waits before answering. */
    snapshotDelay: 0,
    /** follower count the snapshot ships (the signed-out tier). */
    snapshotFollowers: 3
  }
}))

function chain() {
  const result = () => Promise.resolve({ data: [], count: state.followCount, error: null })
  const links: Record<string, unknown> = {
    eq: () => links,
    in: () => links,
    or: () => links,
    order: () => links,
    limit: () => links,
    ilike: () => links,
    maybeSingle: () => Promise.resolve({ data: null, error: null }),
    then: (...args: Parameters<Promise<unknown>['then']>) => result().then(...args)
  }
  return links
}

const client = {
  from: vi.fn(() => ({ select: () => chain(), delete: () => chain() })),
  rpc: vi.fn(async (name: string, args: unknown) => {
    state.rpcCalls.push({ name, args })
    return { data: [], error: null }
  }),
  channel: vi.fn(() => ({ on: vi.fn().mockReturnThis(), subscribe: vi.fn() })),
  removeChannel: vi.fn(),
  storage: { from: vi.fn(() => ({ remove: async () => ({ error: null }) })) }
}

mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useAuth', () => () => authMock)
mockNuxtImport('useAuthModal', () => () => ({ openAuth: openAuthMock }))

const PROFILE = {
  id: 'p-1',
  username: 'ada',
  display_name: 'Ada Lovelace',
  description: 'Analytical engines.',
  avatar_url: null,
  banner_url: null,
  country_code: 'GB',
  accent_color: null,
  show_country_on_posts: true,
  show_accent_on_posts: true,
  default_post_visibility: 'public',
  profile_theme_preset: null,
  profile_theme: null,
  showcase_badges: [],
  storage_mode: 'cloud',
  is_official: false,
  payout_wallet: null,
  marketplace_terms_version: null,
  marketplace_terms_wallet: null,
  marketplace_terms_signature: null,
  marketplace_terms_signed_at: null,
  updated_at: '2026-07-01T00:00:00Z'
}

const POST = {
  id: 'post-1',
  profile_id: 'p-1',
  body: 'a public note',
  kind: 'text',
  artifact: null,
  visibility: 'public',
  like_count: 0,
  comment_count: 0,
  install_count: 0,
  pinned_at: null,
  created_at: '2026-07-01T00:00:00Z',
  updated_at: '2026-07-01T00:00:00Z',
  media: []
}

const snapshot = {
  profile: PROFILE,
  posts: [POST],
  boards: [],
  sharedScreens: [] as unknown[],
  counts: { posts: 1, followers: 3, following: 2 }
}

registerEndpoint('/api/public-profile/ada', async () => {
  if (state.snapshotDelay) await new Promise((resolve) => setTimeout(resolve, state.snapshotDelay))
  return { ...snapshot, counts: { ...snapshot.counts, followers: state.snapshotFollowers } }
})

/** Mount as a visitor would (the panel peek path: no snapshot handed down). */
async function mountPeek() {
  const wrapper = await mountSuspended(ProfileSurface, {
    props: { username: 'ada', variant: 'panel' as const }
  })
  await vi.waitFor(() => expect(wrapper.text()).toContain('Ada Lovelace'))
  await nextTick()
  return wrapper
}

describe('AccountProfileSurface — a visitor', () => {
  beforeEach(() => {
    useState('profile-surface-navigation').value = {}
    authMock.isAuthenticated.value = false
    authMock.userId.value = null
    authMock.profile.value = null
    state.rpcCalls = []
    state.followCount = 0
    state.snapshotDelay = 0
    state.snapshotFollowers = 3
    vi.clearAllMocks()
  })

  it('fetches the public snapshot and renders the hero + posts', async () => {
    const wrapper = await mountPeek()

    expect(wrapper.text()).toContain('Ada Lovelace')
    expect(wrapper.text()).toContain('@ada')
    expect(wrapper.text()).toContain('Analytical engines.')
    // Counts come from the snapshot until the exact client read lands.
    expect(wrapper.text()).toContain('followers')
    // The snapshot's posts are on screen without a second round trip.
    expect(wrapper.text()).toContain('a public note')
  })

  it('lays the posts out as the Discover mosaic — phone-shaped cards, not timeline cards', async () => {
    const wrapper = await mountPeek()

    const mosaic = wrapper.find('[data-testid="profile-posts-mosaic"]')
    expect(mosaic.exists()).toBe(true)
    const cards = mosaic.findAll('[data-testid="mosaic-card"]')
    expect(cards).toHaveLength(1)
    expect(cards[0]!.attributes('data-post-id')).toBe('post-1')
    expect(cards[0]!.text()).toContain('a public note')
  })

  it('offers the public tab set — and none of the owner surfaces', async () => {
    const wrapper = await mountPeek()

    // Replies/Likes folded into Activity; boards/dashboards only when present.
    for (const label of ['Posts', 'Photos', 'Videos', 'Widgets', 'Activity']) {
      expect(wrapper.find(`button[aria-label="${label}"]`).exists()).toBe(true)
    }
    // No boards and no shared dashboards in this snapshot → no empty tabs.
    expect(wrapper.find('button[aria-label="Boards"]').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="Dashboards"]').exists()).toBe(false)
    // Inbox / Requests / Saved moved to Account → Inbox — Profile never renders them.
    for (const label of ['Inbox', 'Requests', 'Saved']) {
      expect(wrapper.find(`button[aria-label="${label}"]`).exists()).toBe(false)
    }
    // Someone else's profile offers the social actions, not the editor.
    expect(wrapper.findAll('button').some((b) => b.text().includes('Follow'))).toBe(true)
    expect(wrapper.findAll('button').some((b) => b.text().includes('Edit profile'))).toBe(false)
  })

  it('restores a collection tab and its scroll position when returning from a post', async () => {
    const first = await mountPeek()
    await first.get('button[aria-label="Photos"]').trigger('click')
    await nextTick()
    const host = document.scrollingElement as HTMLElement
    host.scrollTop = 240
    first.unmount()
    host.scrollTop = 0
    const returned = await mountPeek()
    await nextTick()
    expect(returned.find('[data-testid="profile-photos-mosaic"]').exists()).toBe(true)
    expect(host.scrollTop).toBe(240)
  })

  it('reveals the active tab inside a 320px rail without moving vertical scroll', async () => {
    let resize: (() => void) | undefined
    vi.stubGlobal('ResizeObserver', class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(target: Element) { if (target.hasAttribute('data-profile-tab-rail')) resize = () => this.callback([], this as unknown as ResizeObserver) }
      unobserve() {}
      disconnect() {}
    })
    try {
      const wrapper = await mountPeek()
      const rail = wrapper.get('[data-profile-tab-rail]').element as HTMLElement
      const active = wrapper.get('button[aria-label="Widgets"]').element
      vi.spyOn(rail, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, 320, 36))
      vi.spyOn(active, 'getBoundingClientRect').mockImplementation(() => new DOMRect(280 - rail.scrollLeft, 0, 95, 32))
      await wrapper.get('button[aria-label="Widgets"]').trigger('click')
      await nextTick()
      expect(active.getBoundingClientRect().right).toBeLessThanOrEqual(320)
      const host = document.scrollingElement as HTMLElement
      host.scrollTop = 180
      rail.scrollLeft = 0
      expect(resize).toBeTypeOf('function')
      resize?.()
      expect(active.getBoundingClientRect().right).toBeLessThanOrEqual(320)
      expect(host.scrollTop).toBe(180)
      wrapper.unmount()
      const returned = await mountPeek()
      await nextTick()
      expect(returned.find('[data-testid="profile-widgets-mosaic"]').exists()).toBe(true)
      expect(host.scrollTop).toBe(180)
    } finally { vi.unstubAllGlobals() }
  })

  it('loads profile activity through the profile_activity rpc when Activity opens', async () => {
    const wrapper = await mountPeek()
    state.rpcCalls = []

    await wrapper.find('button[aria-label="Activity"]').trigger('click')
    await new Promise((resolve) => setTimeout(resolve, 0))
    await nextTick()

    expect(state.rpcCalls.some(
      (call) => call.name === 'profile_activity'
        && (call.args as { p_type?: string | null }).p_type == null
    )).toBe(true)
  })
})

describe('AccountProfileSurface — the counts', () => {
  beforeEach(() => {
    authMock.isAuthenticated.value = true
    authMock.userId.value = 'p-1'
    authMock.profile.value = PROFILE
    state.rpcCalls = []
    state.followCount = 0
    state.snapshotDelay = 0
    state.snapshotFollowers = 3
    vi.clearAllMocks()
  })

  /** The You tab hands the profile down, so the exact count lands FIRST and the
   *  self-fetched snapshot (public tier) resolves after it — it must not win. */
  it('keeps the exact follower count when the snapshot resolves after it', async () => {
    state.followCount = 4
    state.snapshotFollowers = 0
    state.snapshotDelay = 20

    const wrapper = await mountSuspended(ProfileSurface, {
      props: { username: 'ada', profile: PROFILE, own: true, variant: 'panel' as const }
    })
    const counts = () => wrapper.text().replace(/\s+/g, ' ')

    await vi.waitFor(() => expect(counts()).toContain('4 followers'))
    await new Promise((resolve) => setTimeout(resolve, 60))
    await nextTick()
    expect(counts()).toContain('4 followers')
  })

  it('offers the same public tab set on your own profile too — no Inbox/Requests/Saved here', async () => {
    const wrapper = await mountSuspended(ProfileSurface, {
      props: { username: 'ada', profile: PROFILE, own: true, variant: 'panel' as const }
    })
    await vi.waitFor(() => expect(wrapper.text()).toContain('Ada Lovelace'))

    // Owner always gets Boards (create affordance); replies/likes live in Activity.
    for (const label of ['Posts', 'Photos', 'Videos', 'Widgets', 'Activity', 'Boards']) {
      expect(wrapper.find(`button[aria-label="${label}"]`).exists()).toBe(true)
    }
    for (const label of ['Inbox', 'Requests', 'Saved']) {
      expect(wrapper.find(`button[aria-label="${label}"]`).exists()).toBe(false)
    }
    // The owner still gets to edit and add boards.
    expect(wrapper.find('button[aria-label="Edit profile"]').exists()).toBe(true)
  })
})
