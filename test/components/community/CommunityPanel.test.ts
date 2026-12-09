import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import CommunityPanel from '~/components/community/CommunityPanel.vue'
import { useCommunity } from '~/composables/ui-chrome/useCommunity'
import { usePanelExpand } from '~/composables/ui-chrome/usePanelExpand'

// The places mount real tabs that call Supabase, and the test env points it at
// localhost:54321, where nothing listens. @nuxtjs/supabase retries each refused call
// with a console.warn and a delay, so on CI the retries were still logging when the
// file's worker closed: vitest counted each pending log as an unhandled error and
// failed the shard. Answer Supabase at once with a 503 instead: the tabs take the
// same error path, with no retry and nothing left running after the last test.
const realFetch = globalThis.fetch
const SUPABASE_PATH = /\/(rest|auth|storage|functions|realtime)\/v1\//

describe('CommunityPanel', () => {
  beforeAll(() => {
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (!SUPABASE_PATH.test(url)) return realFetch(input, init)
      return Promise.resolve(new Response(JSON.stringify({ message: 'Supabase is offline in tests' }), {
        status: 503,
        headers: { 'content-type': 'application/json' }
      }))
    }) as typeof fetch
  })

  afterAll(() => {
    globalThis.fetch = realFetch
  })

  beforeEach(() => {
    if (typeof globalThis.history === 'undefined') {
      vi.stubGlobal('history', window.history)
    }
    const { communityOpen, communityActiveTab } = useCommunity()
    const { collapsePanel } = usePanelExpand()
    communityOpen.value = false
    communityActiveTab.value = 'home'
    // A place asked for before the panel exists waits here and is honoured as it
    // mounts (see CommunityPanel): start every test with none waiting.
    useState('nexow-community-target-tab-request').value = null
    // Maximizing is shared panel chrome now, not community-owned state.
    collapsePanel()
  })

  it('renders the five named places when open', async () => {
    const { communityOpen } = useCommunity()
    communityOpen.value = true
    const wrapper = await mountSuspended(CommunityPanel)
    // Width is an inline style (resizable panels), not a fixed Tailwind class.
    expect(wrapper.find('aside').attributes('style')).toContain('width: 380px')
    expect(wrapper.text()).toContain('Community')
    // Home / Explore / Rooms / Messages / Notifications — every one spelled out.
    for (const label of ['Home', 'Explore', 'Rooms', 'Messages', 'Notifications']) {
      const tab = wrapper.find(`[role="tab"][aria-label="${label}"]`)
      expect(tab.exists()).toBe(true)
      expect(tab.text()).toContain(label)
    }
    // Search and the DAO are not tabs; neither is anything that used to be one.
    for (const label of ['Search', 'DAO', 'Inbox', 'Discover', 'You', 'People', 'Marketplace', 'Friends', 'Following']) {
      expect(wrapper.find(`[role="tab"][aria-label="${label}"]`).exists()).toBe(false)
    }
  })

  it('opens the search from the title bar, over the active tab, and Back leaves it', async () => {
    const { communityOpen } = useCommunity()
    communityOpen.value = true
    const wrapper = await mountSuspended(CommunityPanel)

    await wrapper.find('[data-testid="community-search-open"]').trigger('click')
    await vi.waitFor(() => expect(wrapper.find('[data-testid="community-search"]').exists()).toBe(true))
    expect(wrapper.find('input[placeholder="Search people, widgets and posts…"]').exists()).toBe(true)
    // The places stay where they were: the search lies over them.
    expect(wrapper.find('[role="tab"][aria-label="Home"]').attributes('aria-selected')).toBe('true')

    await wrapper.find('button[aria-label="Close search"]').trigger('click')
    await vi.waitFor(() => expect(wrapper.find('[data-testid="community-search"]').exists()).toBe(false))
  })

  it('opens the search with "/" from anywhere in the panel', async () => {
    const { communityOpen } = useCommunity()
    communityOpen.value = true
    const wrapper = await mountSuspended(CommunityPanel)

    await wrapper.find('aside').trigger('keydown', { key: '/' })
    await vi.waitFor(() => expect(wrapper.find('[data-testid="community-search"]').exists()).toBe(true))
  })

  it('the close button collapses the panel', async () => {
    const { communityOpen } = useCommunity()
    communityOpen.value = true
    const wrapper = await mountSuspended(CommunityPanel)
    await wrapper.find('button[aria-label="Close community"]').trigger('click')
    expect(communityOpen.value).toBe(false)
  })

  it('selecting the Rooms tab renders the Rooms tab body', async () => {
    const { communityOpen } = useCommunity()
    communityOpen.value = true
    const wrapper = await mountSuspended(CommunityPanel)

    await wrapper.find('[role="tab"][aria-label="Rooms"]').trigger('click')
    await vi.waitFor(() => expect(wrapper.find('[data-testid="rooms-browse"]').exists()).toBe(true))
    // Browsing is named; starting a room is the title bar's Create, not a second "+".
    expect(wrapper.find('[data-testid="rooms-browse"]').text()).toContain('Discover')
    expect(wrapper.find('button[aria-label="New room"]').exists()).toBe(false)
  })

  it('has one Create action, in the title bar', async () => {
    const { communityOpen } = useCommunity()
    communityOpen.value = true
    const wrapper = await mountSuspended(CommunityPanel)

    expect(wrapper.findAll('[data-testid="community-create"]')).toHaveLength(1)
    expect(wrapper.find('[data-testid="community-create"]').text()).toContain('Create')
    // Neither the toolbar's New post nor the floating pen survive beside it.
    expect(wrapper.find('[data-testid="discover-new-post"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="community-compose-fab"]').exists()).toBe(false)
  })

  it('Explore names its two views, its widget filter and the categories', async () => {
    const { communityOpen } = useCommunity()
    communityOpen.value = true
    const wrapper = await mountSuspended(CommunityPanel)

    await wrapper.find('[role="tab"][aria-label="Explore"]').trigger('click')
    await vi.waitFor(() => expect(wrapper.find('[data-testid="discover-views"]').exists()).toBe(true))

    // Mosaic + TikTok-style reels, by name.
    const views = wrapper.find('[data-testid="discover-views"]')
    expect(views.text()).toContain('Mosaic')
    expect(views.text()).toContain('Reels')
    expect(wrapper.find('[data-testid="feed-filter-widgets"]').text()).toContain('Only widgets')
    // The categories are offered here, by name.
    expect(wrapper.find('[data-testid="feed-filter-category-news"]').exists()).toBe(true)
    // The tile shape is a named control of the toolbar, not a pair of icons over the cards.
    expect(wrapper.find('[data-testid="mosaic-shape-tabs"]').exists()).toBe(false)
    // No mosaic tile can be resized any more.
    expect(wrapper.find('button[aria-label="Resize tile"]').exists()).toBe(false)
  })

  it('a category picked in the search narrows Explore and closes the search', async () => {
    const { communityOpen } = useCommunity()
    communityOpen.value = true
    const wrapper = await mountSuspended(CommunityPanel)

    await wrapper.find('[data-testid="community-search-open"]').trigger('click')
    await vi.waitFor(() => expect(wrapper.find('[data-testid="community-search-category-news"]').exists()).toBe(true))
    await wrapper.find('[data-testid="community-search-category-news"]').trigger('click')

    await vi.waitFor(() => expect(wrapper.find('[data-testid="feed-filter-category-news"]').exists()).toBe(true))
    expect(wrapper.find('[data-testid="community-search"]').exists()).toBe(false)
    expect(wrapper.find('[role="tab"][aria-label="Explore"]').attributes('aria-selected')).toBe('true')
    expect(wrapper.find('[data-testid="feed-filter-category-news"]').attributes('aria-pressed')).toBe('true')
    expect(wrapper.find('[data-testid="feed-filter-widgets"]').attributes('aria-checked')).toBe('true')
  })

  it('the DAO is not a tab: Home\'s Governance door opens it over the panel, with a way back', async () => {
    const { communityOpen, openCommunityTab } = useCommunity()
    communityOpen.value = true
    const wrapper = await mountSuspended(CommunityPanel)

    // What every old `?community=dao` link and caller still asks for.
    openCommunityTab('dao')
    await vi.waitFor(() => expect(wrapper.find('[data-testid="community-dao-overlay"]').exists()).toBe(true))

    await wrapper.find('[data-testid="community-dao-overlay"] button').trigger('click')
    await vi.waitFor(() => expect(wrapper.find('[data-testid="community-dao-overlay"]').exists()).toBe(false))
  })

  it.each([
    ['inbox', 'Notifications'],
    ['notifications', 'Notifications'],
    ['messages', 'Messages'],
    ['contacts', 'Messages'],
    ['discover', 'Home'],
    ['following', 'Home'],
    ['marketplace', 'Explore']
  ] as const)('an old "%s" link lands on %s', async (target, label) => {
    const { communityOpen, openCommunityTab } = useCommunity()
    communityOpen.value = true
    const wrapper = await mountSuspended(CommunityPanel)

    openCommunityTab(target)
    // Landing on Messages mounts AccountMessagesTab: on a busy CI runner that took
    // 1.86 s, past waitFor's 1 s default, so give it the 3 s other panel tests use.
    await vi.waitFor(() =>
      expect(wrapper.find(`[role="tab"][aria-label="${label}"]`).attributes('aria-selected')).toBe('true'),
    { timeout: 3000 }
    )
  })

  // The panel's code is loaded on demand: a link can ask for a place before the
  // component exists. The request must survive until it mounts.
  it('honours a place asked for before the panel was mounted', async () => {
    const { openCommunityTab, communityUrlTab } = useCommunity()
    openCommunityTab('chat')
    // The address bar already says so, for the deep-link engine to mirror.
    expect(communityUrlTab.value).toBe('chat')

    const wrapper = await mountSuspended(CommunityPanel)
    await vi.waitFor(() =>
      expect(wrapper.find('[role="tab"][aria-label="Rooms"]').attributes('aria-selected')).toBe('true')
    )
  })

  it('maximized is still the full sheet', async () => {
    const { communityOpen } = useCommunity()
    const { togglePanelExpanded } = usePanelExpand()
    communityOpen.value = true
    togglePanelExpanded('community')
    const wrapper = await mountSuspended(CommunityPanel)
    expect(wrapper.find('.chrome-panel-expanded--full').exists()).toBe(true)
  })
})
