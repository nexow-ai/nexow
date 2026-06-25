import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import AppearanceSection from '~/components/settings/appearance/AppearanceSection.vue'

describe('AppearanceSection', () => {
  it('renders its title and default slot, with no reset control by default', async () => {
    const wrapper = await mountSuspended(AppearanceSection, {
      props: { title: 'Accent' },
      slots: { default: () => 'inner content' }
    })
    expect(wrapper.text()).toContain('Accent')
    expect(wrapper.text()).toContain('inner content')
    expect(wrapper.find('button[aria-label="Reset to default"]').exists()).toBe(false)
  })

  it('shows a reset control when customized and emits reset on click', async () => {
    const wrapper = await mountSuspended(AppearanceSection, {
      props: { title: 'Accent', customized: true }
    })
    const btn = wrapper.find('button[aria-label="Reset to default"]')
    expect(btn.exists()).toBe(true)
    await btn.trigger('click')
    expect(wrapper.emitted('reset')).toHaveLength(1)
  })
})
