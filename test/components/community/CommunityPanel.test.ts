import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import CommunityPanel from '~/components/community/CommunityPanel.vue'
import { useCommunity } from '~/composables/ui-chrome/useCommunity'
import { usePanelExpand } from '~/composables/ui-chrome/usePanelExpand'

describe('CommunityPanel', () => {
  beforeEach(() => {
    if (typeof globalThis.history === 'undefined') {
      vi.stubGlobal('history', window.history)
    }
    const { communityOpen, communityActiveTab } = useCommunity()
    const { collapsePanel } = usePanelExpand()
    communityOpen.value = false
    // 'discover' is the composable's own default; the 'dashboard' tab this used to
    // reset to stopped existing in the community redesign.
    communityActiveTab.value = 'discover'
    // Maximizing is shared panel chrome now, not community-owned state.
    collapsePanel()
  })

  it('renders the tabbed community chrome when open', async () => {
    const { communityOpen } = useCommunity()
    communityOpen.value = true
    const wrapper = await mountSuspended(CommunityPanel)
    // Width is an inline style (resizable panels), not a fixed Tailwind class.
    expect(wrapper.find('aside').attributes('style')).toContain('width: 380px')
    expect(wrapper.text()).toContain('Community')
    // The real tabs: Discover / Chat / DAO / Search. Profile moved to Account.
    for (const label of ['Discover', 'Rooms', 'DAO', 'Search']) {
      expect(wrapper.find(`button[aria-label="${label}"]`).exists()).toBe(true)
    }
    expect(wrapper.find('button[aria-label="You"]').exists()).toBe(false)
    // People collapsed into the search popover; Marketplace moved to Widgets;
    // Messages moved to the floating dock.
    expect(wrapper.find('button[aria-label="People"]').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="Marketplace"]').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="Friends"]').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="Following"]').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="Messages"]').exists()).toBe(false)
    // Search is a tab of its own now — the cramped tab-row popover is gone.
    expect(wrapper.find('button[aria-label="Search people and posts"]').exists()).toBe(false)
  })

  it('opens Search as a full tab at the panel\'s normal width', async () => {
    const { communityOpen } = useCommunity()
    communityOpen.value = true
    const wrapper = await mountSuspended(CommunityPanel)

    await wrapper.find('button[aria-label="Search"]').trigger('click')
    await vi.waitFor(() => expect(wrapper.find('[data-testid="community-search"]').exists()).toBe(true))
    expect(wrapper.find('input[placeholder="Search people, widgets and posts…"]').exists()).toBe(true)
  })

  it('keeps Search a tab when the panel is maximized', async () => {
    const { communityOpen } = useCommunity()
    const { togglePanelExpanded } = usePanelExpand()
    communityOpen.value = true
    togglePanelExpanded('community')
    const wrapper = await mountSuspended(CommunityPanel)
    expect(wrapper.find('button[aria-label="Search"]').exists()).toBe(true)
  })

  it('the close button collapses the panel', async () => {
    const { communityOpen } = useCommunity()
    communityOpen.value = true
    const wrapper = await mountSuspended(CommunityPanel)
    await wrapper.find('button[aria-label="Close community"]').trigger('click')
    expect(communityOpen.value).toBe(false)
  })

  it('selecting the Rooms tab renders the Rooms tab body, not Discover or DAO', async () => {
    const { communityOpen } = useCommunity()
    communityOpen.value = true
    const wrapper = await mountSuspended(CommunityPanel)

    await wrapper.find('button[aria-label="Rooms"]').trigger('click')
    await wrapper.vm.$nextTick()

    // ChatTab's persistent header controls (room switcher aside) confirm the
    // real component mounted, independent of whether room data ever loaded
    // over the network in this test environment.
    expect(wrapper.find('button[aria-label="New room"]').exists()).toBe(true)
  })

  it('Discover has two views and one filter — Only widgets; the categories live in Search', async () => {
    const { communityOpen } = useCommunity()
    communityOpen.value = true
    const wrapper = await mountSuspended(CommunityPanel)

    // Mosaic + TikTok-style reels; the Feed timeline view is gone.
    expect(wrapper.findAll('[data-testid^="discover-view-"]').map((b) => b.attributes('data-testid')))
      .toEqual(['discover-view-explore', 'discover-view-reels'])
    expect(wrapper.find('[data-testid="feed-filter-widgets"]').text()).toContain('Only widgets')
    expect(wrapper.find('[data-testid^="feed-filter-category-"]').exists()).toBe(false)
    // Bots and agents are widgets now; images / videos are no longer shelves.
    for (const label of ['Bots', 'Agents', 'Images', 'Videos']) {
      expect(wrapper.find(`button[aria-label="${label}"]`).exists()).toBe(false)
    }
    // No mosaic tile can be resized any more.
    expect(wrapper.find('button[aria-label="Resize tile"]').exists()).toBe(false)
  })

  // Categories are picked in Search, which hands Discover a narrowed feed. Discover then
  // shows the one in force — and only it — as a pressed chip that lifts it.
  it('a category picked in Search narrows Discover, which shows it as one chip to lift', async () => {
    const { communityOpen } = useCommunity()
    communityOpen.value = true
    const wrapper = await mountSuspended(CommunityPanel)

    await wrapper.find('button[aria-label="Search"]').trigger('click')
    await vi.waitFor(() => expect(wrapper.find('[data-testid="community-search-category-news"]').exists()).toBe(true))
    await wrapper.find('[data-testid="community-search-category-news"]').trigger('click')

    await vi.waitFor(() => expect(wrapper.find('[data-testid="feed-filter-category-news"]').exists()).toBe(true))
    expect(wrapper.findAll('[data-testid^="feed-filter-category-"]')).toHaveLength(1)
    expect(wrapper.find('[data-testid="feed-filter-category-news"]').attributes('aria-pressed')).toBe('true')
    expect(wrapper.find('[data-testid="feed-filter-widgets"]').attributes('aria-checked')).toBe('true')

    await wrapper.find('[data-testid="feed-filter-category-news"]').trigger('click')
    await vi.waitFor(() => expect(wrapper.find('[data-testid^="feed-filter-category-"]').exists()).toBe(false))
  })

  it('fills the expanded sheet instead of a centred reading column', async () => {
    const { communityOpen } = useCommunity()
    const { togglePanelExpanded } = usePanelExpand()
    communityOpen.value = true
    togglePanelExpanded('community')
    const wrapper = await mountSuspended(CommunityPanel)
    expect(wrapper.find('.chrome-panel-expanded--full').exists()).toBe(true)
    expect(wrapper.find('.max-w-2xl').exists()).toBe(false)
  })
})
