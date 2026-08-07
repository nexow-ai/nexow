// The sub-header row every side panel puts under its title bar. It is one element
// and one slot, but the element is load-bearing: `.chrome-panel-subheader` is the
// hook the theme's straight rule is drawn on, and UiSegmentedControl's `tabs`
// variant only reads as tabs inside a container that HAS that rule. So the thing
// worth asserting is that the class is on the slot's own parent, not on some
// wrapper around it.

import { describe, it, expect } from 'vitest'
import { h } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import PanelSubheader from '~/components/ui/PanelSubheader.vue'

describe('PanelSubheader', () => {
  it('is the rule-carrying row itself, with the content inside it', async () => {
    const wrapper = await mountSuspended(PanelSubheader, {
      slots: { default: () => h('span', { class: 'custom-row' }, 'Agent picker') }
    })
    expect(wrapper.classes()).toContain('chrome-panel-subheader')
    const content = wrapper.find('.custom-row')
    expect(content.exists()).toBe(true)
    expect(content.element.parentElement).toBe(wrapper.element)
    expect(wrapper.text()).toBe('Agent picker')
  })

  it('renders the row even with nothing in it, so the rule never disappears', async () => {
    const wrapper = await mountSuspended(PanelSubheader)
    expect(wrapper.find('.chrome-panel-subheader').exists()).toBe(true)
    expect(wrapper.text()).toBe('')
  })

  it('passes several children through in order', async () => {
    const wrapper = await mountSuspended(PanelSubheader, {
      slots: { default: () => [h('button', 'One'), h('button', 'Two')] }
    })
    expect(wrapper.findAll('button').map(b => b.text())).toEqual(['One', 'Two'])
  })
})
