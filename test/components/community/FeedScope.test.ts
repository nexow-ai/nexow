// The Discover feed's scope pill (everyone / contacts / following). It is a
// three-state radio drawn as buttons, so the promises are: all three scopes are
// always offered, exactly one reads as pressed, and clicking one asks the parent
// to switch rather than switching anything itself.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import FeedScope from '~/components/community/FeedScope.vue'
import type { FeedScope as Scope } from '~/composables/community/useCommunityFeed'

const mount = (modelValue: Scope): Promise<VueWrapper> =>
  mountSuspended(FeedScope, { props: { modelValue } }) as unknown as Promise<VueWrapper>

describe('CommunityFeedScope', () => {
  it('offers every scope, labelled, inside a labelled group', async () => {
    const wrapper = await mount('discover')
    const buttons = wrapper.findAll('button')
    expect(buttons).toHaveLength(3)
    expect(buttons.map((b) => b.text())).toEqual(['Everyone', 'Contacts', 'Following'])
    expect(wrapper.find('[role="group"]').attributes('aria-label')).toBe('Feed scope')
  })

  it('presses exactly the selected scope', async () => {
    const wrapper = await mount('contacts')
    const pressed = wrapper.findAll('button').filter((b) => b.attributes('aria-pressed') === 'true')
    expect(pressed).toHaveLength(1)
    expect(pressed[0]!.text()).toBe('Contacts')
    // …and the selected one is the one carrying the raised styling.
    expect(pressed[0]!.classes()).toContain('bg-default')
    expect(wrapper.findAll('button')[0]!.classes()).not.toContain('bg-default')
  })

  it('asks the parent to switch instead of switching itself', async () => {
    const wrapper = await mount('discover')
    await wrapper.findAll('button')[2]!.trigger('click')
    expect(wrapper.emitted('update:modelValue')).toEqual([['following']])
    // The pill is controlled: without a new prop it still shows the old scope.
    expect(wrapper.findAll('button')[0]!.attributes('aria-pressed')).toBe('true')
  })

  it('re-emits the already-selected scope too, so the parent decides', async () => {
    const wrapper = await mount('following')
    await wrapper.findAll('button')[2]!.trigger('click')
    expect(wrapper.emitted('update:modelValue')).toEqual([['following']])
  })

  it('follows the prop when the parent switches scope', async () => {
    const wrapper = await mount('discover')
    await wrapper.setProps({ modelValue: 'contacts' })
    const pressed = wrapper.findAll('button').filter((b) => b.attributes('aria-pressed') === 'true')
    expect(pressed.map((b) => b.text())).toEqual(['Contacts'])
  })
})
