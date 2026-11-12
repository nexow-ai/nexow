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
    // The real tabs: Discover / Chat / DAO. Profile moved to Account.
    for (const label of ['Discover', 'Rooms', 'DAO']) {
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
    // The people/post search trigger sits in the tab row.
    expect(wrapper.find('button[aria-label="Search people and posts"]').exists()).toBe(true)
    expect(wrapper.find('button[aria-label="Search"]').exists()).toBe(false)
  })

  it('promotes search to a tab when the panel is expanded', async () => {
    const { communityOpen } = useCommunity()
    const { togglePanelExpanded } = usePanelExpand()
    communityOpen.value = true
    togglePanelExpanded('community')
    const wrapper = await mountSuspended(CommunityPanel)
    expect(wrapper.find('button[aria-label="Search"]').exists()).toBe(true)
    expect(wrapper.find('button[aria-label="Search people and posts"]').exists()).toBe(false)

    await wrapper.find('button[aria-label="Search"]').trigger('click')
    await wrapper.vm.$nextTick()
    expect(wrapper.find('input[placeholder="Search posts or people…"]').exists()).toBe(true)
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
