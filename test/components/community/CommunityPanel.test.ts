import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import CommunityPanel from '~/components/community/CommunityPanel.vue'
import { useCommunity } from '~/composables/ui-chrome/useCommunity'

describe('CommunityPanel', () => {
  beforeEach(() => {
    if (typeof globalThis.history === 'undefined') {
      vi.stubGlobal('history', window.history)
    }
    const { communityOpen, communityActiveTab, communityExpanded } = useCommunity()
    communityOpen.value = false
    communityActiveTab.value = 'dashboard'
    communityExpanded.value = false
  })

  it('renders the tabbed community chrome when open', async () => {
    const { communityOpen } = useCommunity()
    communityOpen.value = true
    const wrapper = await mountSuspended(CommunityPanel)
    // Width is an inline style (resizable panels), not a fixed Tailwind class.
    expect(wrapper.find('aside').attributes('style')).toContain('width: 320px')
    expect(wrapper.text()).toContain('Community')
    // Discover is the panel home button; People stays as the social tab.
    for (const label of ['Discover', 'People']) {
      expect(wrapper.find(`button[aria-label="${label}"]`).exists()).toBe(true)
    }
    // Marketplace moved to Widgets; Messages moved to the floating dock.
    expect(wrapper.find('button[aria-label="Marketplace"]').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="Contacts"]').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="Following"]').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="Messages"]').exists()).toBe(false)
  })

  it('the close button collapses the panel', async () => {
    const { communityOpen } = useCommunity()
    communityOpen.value = true
    const wrapper = await mountSuspended(CommunityPanel)
    await wrapper.find('button[aria-label="Close community"]').trigger('click')
    expect(communityOpen.value).toBe(false)
  })
})
