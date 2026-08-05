// The feed's content-type chip row. Its one subtlety is the Widgets chip: in the
// in-app panel it is not a filter at all, it is a door to the Marketplace panel.
// These tests pin both readings — filter vs link-out — because a link-out chip
// that still reports itself as a pressed filter would lie to screen readers and
// would swallow the navigation.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import CommunityFeedFilters from '~/components/community/CommunityFeedFilters.vue'
import type { FeedView } from '~/composables/community/useCommunityFeed'

const mount = (modelValue: FeedView, widgetsLinkOut = false): Promise<VueWrapper> =>
  mountSuspended(CommunityFeedFilters, {
    props: { modelValue, widgetsLinkOut }
  }) as unknown as Promise<VueWrapper>

const chip = (wrapper: VueWrapper, label: string) =>
  wrapper.findAll('button').find((b) => b.text() === label)!

describe('CommunityFeedFilters', () => {
  it('renders every view in order, translated', async () => {
    const wrapper = await mount('all')
    expect(wrapper.findAll('button').map((b) => b.text()))
      .toEqual(['Discover', 'All', 'Images', 'Videos', 'Widgets', 'Reels'])
  })

  it('marks only the selected view as pressed', async () => {
    const wrapper = await mount('image')
    const pressed = wrapper.findAll('button').filter((b) => b.attributes('aria-pressed') === 'true')
    expect(pressed.map((b) => b.text())).toEqual(['Images'])
    expect(chip(wrapper, 'Images').classes()).toContain('ring-accented')
    expect(chip(wrapper, 'All').classes()).not.toContain('ring-accented')
  })

  it('emits the picked view and leaves the switch to the parent', async () => {
    const wrapper = await mount('all')
    await chip(wrapper, 'Videos').trigger('click')
    expect(wrapper.emitted('update:modelValue')).toEqual([['video']])
    expect(wrapper.emitted('open-widgets')).toBeUndefined()
  })

  it('filters by widget like any other chip when not linking out', async () => {
    const wrapper = await mount('widget')
    const widgets = chip(wrapper, 'Widgets')
    expect(widgets.attributes('aria-pressed')).toBe('true')
    await widgets.trigger('click')
    expect(wrapper.emitted('update:modelValue')).toEqual([['widget']])
    expect(wrapper.emitted('open-widgets')).toBeUndefined()
  })

  it('turns the Widgets chip into a door to the Marketplace panel', async () => {
    const wrapper = await mount('all', true)
    const widgets = chip(wrapper, 'Widgets')
    // A door is not a filter state: no aria-pressed at all.
    expect(widgets.attributes('aria-pressed')).toBeUndefined()
    await widgets.trigger('click')
    expect(wrapper.emitted('open-widgets')).toHaveLength(1)
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  it('never shows the link-out chip as the active filter', async () => {
    // Even asked to select 'widget', a link-out chip must not read as selected —
    // clicking it navigates away, so "you are here" would be a lie.
    const wrapper = await mount('widget', true)
    const widgets = chip(wrapper, 'Widgets')
    expect(widgets.attributes('aria-pressed')).toBeUndefined()
    expect(widgets.classes()).not.toContain('ring-accented')
    expect(wrapper.findAll('button').filter((b) => b.attributes('aria-pressed') === 'true')).toHaveLength(0)
  })

  it('leaves the other chips filtering normally in link-out mode', async () => {
    const wrapper = await mount('all', true)
    await chip(wrapper, 'Discover').trigger('click')
    expect(wrapper.emitted('update:modelValue')).toEqual([['explore']])
    expect(wrapper.emitted('open-widgets')).toBeUndefined()
  })
})
