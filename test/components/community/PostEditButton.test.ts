// CommunityPostEditButton: the affordance that enforces the 1-hour self-edit
// window in the UI. Its whole promise is conditional existence — inside the
// window it is a pencil that says how long is left; outside it, it renders
// nothing at all, so no surface can offer an edit the server will refuse.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import PostEditButton from '~/components/community/PostEditButton.vue'
import { POST_EDIT_WINDOW_MS } from '~/utils/postEditWindow'

const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString()

describe('CommunityPostEditButton', () => {
  it('renders a pencil for a fresh post, labelled for screen readers', async () => {
    const wrapper = await mountSuspended(PostEditButton, {
      props: { createdAt: minutesAgo(1) }
    })
    const button = wrapper.find('button[aria-label="Edit post"]')
    expect(button.exists()).toBe(true)
    await button.trigger('click')
    expect(wrapper.emitted('click')).toHaveLength(1)
  })

  it('renders nothing once the edit window has closed', async () => {
    const wrapper = await mountSuspended(PostEditButton, {
      props: { createdAt: new Date(Date.now() - POST_EDIT_WINDOW_MS - 1000).toISOString() }
    })
    expect(wrapper.find('button').exists()).toBe(false)
    expect(wrapper.text()).toBe('')
  })

  it('treats an unparseable timestamp as expired rather than editable', async () => {
    const wrapper = await mountSuspended(PostEditButton, {
      props: { createdAt: 'not-a-date' }
    })
    expect(wrapper.find('button').exists()).toBe(false)
  })

  it('counts down the remaining time in the tooltip', async () => {
    const fresh = await mountSuspended(PostEditButton, {
      props: { createdAt: minutesAgo(1) }
    })
    // 59 minutes left rounds up to the "1h" bucket.
    expect(fresh.findComponent({ name: 'UTooltip' }).props('text')).toBe('Editable for 1h')

    const nearlyOver = await mountSuspended(PostEditButton, {
      props: { createdAt: minutesAgo(50) }
    })
    expect(nearlyOver.findComponent({ name: 'UTooltip' }).props('text')).toBe('Editable for 10m')
  })

  it('lets the caller name the control for its own surface', async () => {
    const wrapper = await mountSuspended(PostEditButton, {
      props: { createdAt: minutesAgo(1), ariaLabel: 'Edit comment' }
    })
    expect(wrapper.find('button[aria-label="Edit comment"]').exists()).toBe(true)
    expect(wrapper.find('button[aria-label="Edit post"]').exists()).toBe(false)
  })
})
