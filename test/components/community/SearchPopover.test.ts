import { describe, it, expect } from 'vitest'
import { nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import SearchPopover from '~/components/community/SearchPopover.vue'

describe('CommunitySearchPopover', () => {
  it('renders the search trigger button', async () => {
    const wrapper = await mountSuspended(SearchPopover)
    expect(wrapper.find('button[aria-label="Search people and posts"]').exists()).toBe(true)
  })

  it('shows the search hint and kind toggle once opened', async () => {
    await mountSuspended(SearchPopover, { props: { open: true } })
    await nextTick()
    // Popover content teleports to the body.
    const text = document.body.textContent ?? ''
    expect(text).toContain('Search for people to follow.')
    for (const label of ['People', 'Posts']) {
      expect(document.body.querySelector(`button[aria-label="${label}"]`)).toBeTruthy()
    }
  })
})
