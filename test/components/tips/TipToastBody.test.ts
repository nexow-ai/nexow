// The body of a product-tip toast. Everything it renders comes from props, so
// what is worth pinning is the SHAPE: the TIP chip goes in the leading slot with
// the category as its tooltip (the category is context, not a second label
// competing with the title), and the tip's own icon leads the title.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import TipToastBody from '~/components/tips/TipToastBody.vue'

const BASE = {
  badge: 'tip',
  category: 'Widgets',
  icon: 'i-lucide-sparkles',
  title: 'Drag a widget onto another screen',
  description: 'Drop it on a screen tab to move it there.'
}

const mount = (props: Record<string, unknown> = {}) =>
  mountSuspended(TipToastBody, { props: { ...BASE, ...props } })

describe('TipToastBody', () => {
  it('shows the title and the description', async () => {
    const wrapper = await mount()

    expect(wrapper.text()).toContain('Drag a widget onto another screen')
    expect(wrapper.text()).toContain('Drop it on a screen tab to move it there.')
  })

  it('badges the toast, upcased', async () => {
    const wrapper = await mount()
    const badge = wrapper.findComponent({ name: 'UBadge' })

    expect(badge.props('label')).toBe('tip')
    expect(badge.classes()).toContain('uppercase')
  })

  // The category explains WHICH part of the app the tip is about; as a second
  // visible label it would compete with the title for the same glance.
  it('keeps the category in the badge\'s tooltip rather than on screen', async () => {
    const wrapper = await mount()

    expect(wrapper.findComponent({ name: 'UTooltip' }).props('text')).toBe('Widgets')
    expect(wrapper.find('p').text()).not.toContain('Widgets')
  })

  it('leads the title with the tip\'s own icon', async () => {
    const wrapper = await mount({ icon: 'i-lucide-keyboard' })

    expect(wrapper.find('[name="i-lucide-keyboard"]').exists()).toBe(true)
  })
})
