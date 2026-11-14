import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import TabIcon from '~/components/ui/TabIcon.vue'

describe('TabIcon', () => {
  it('prints an ordinary letter as-is', async () => {
    const wrapper = await mountSuspended(TabIcon, { props: { value: 'O' } })
    expect(wrapper.text()).toBe('O')
    expect(wrapper.find('img').exists()).toBe(false)
  })

  it('clips a connection logo to a circle with no white plate', async () => {
    const wrapper = await mountSuspended(TabIcon, {
      props: { value: 'logo:oanda/oanda-icon.png' }
    })
    const plate = wrapper.find('span > span')
    expect(plate.exists()).toBe(true)
    expect(plate.classes()).toContain('rounded-full')
    expect(plate.classes()).not.toContain('bg-white')
    expect(plate.classes()).not.toContain('rounded-[3px]')

    const img = wrapper.find('img')
    expect(img.exists()).toBe(true)
    expect(img.attributes('src')).toBeTruthy()
    expect(img.classes()).toContain('object-cover')
    expect(img.classes()).not.toContain('p-px')
  })

  it('keeps a picture to three quarters of the box — a full-width circle crowded the tab', async () => {
    const wrapper = await mountSuspended(TabIcon, {
      props: { value: 'logo:oanda/oanda-icon.png' }
    })
    expect(wrapper.find('[data-tab-icon-image]').classes()).toContain('w-3/4')
  })

  it('paints an uploaded image the same way, and never prints its data URL', async () => {
    const upload = 'data:image/webp;base64,UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA='
    const wrapper = await mountSuspended(TabIcon, { props: { value: upload } })
    expect(wrapper.find('img').attributes('src')).toBe(upload)
    expect(wrapper.find('[data-tab-icon-image]').classes()).toContain('rounded-full')
    expect(wrapper.text()).toBe('')
  })
})
