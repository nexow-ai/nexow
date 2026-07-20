import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import CommunityPanel from '~/components/community/CommunityPanel.vue'
import { useCommunity } from '~/composables/ui-chrome/useCommunity'

describe('CommunityPanel', () => {
  it('renders the tabbed community chrome when open', async () => {
    const { communityOpen } = useCommunity()
    communityOpen.value = true
    const wrapper = await mountSuspended(CommunityPanel)
    // Width is an inline style (resizable panels), not a fixed Tailwind class.
    expect(wrapper.find('aside').attributes('style')).toContain('width: 320px')
    expect(wrapper.text()).toContain('Community')
    // The social tabs (icon-only buttons carry their label as aria-label).
    for (const label of ['Discover', 'People', 'Marketplace']) {
      expect(wrapper.find(`button[aria-label="${label}"]`).exists()).toBe(true)
    }
    // Following + Messages tabs are signed-in only, and there's no Contacts tab
    // (relations live under Messages).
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
