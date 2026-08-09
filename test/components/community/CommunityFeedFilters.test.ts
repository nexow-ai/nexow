// Discover chrome: exclusive Mosaic/Reels chips plus pluggable content-kind
// multi-select. Neither Mosaic nor Reels is required to be pressed (list page
// passes null); content chips toggle independently.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import CommunityFeedFilters from '~/components/community/CommunityFeedFilters.vue'
import type { FeedView } from '~/composables/community/useCommunityFeed'
import type { ContentKindFilter } from '~/utils/community/contentKindFilter'

const mount = (
  modelValue: FeedView | null,
  kinds: ContentKindFilter[] = []
): Promise<VueWrapper> =>
  mountSuspended(CommunityFeedFilters, {
    props: { modelValue, kinds }
  }) as unknown as Promise<VueWrapper>

/** View chips keep a visible label; content-kind chips are icon-only (aria-label). */
const chip = (wrapper: VueWrapper, label: string) =>
  wrapper
    .findAll('button')
    .find((b) => b.text() === label || b.attributes('aria-label') === label)!

describe('CommunityFeedFilters', () => {
  it('renders Mosaic/Reels then the pluggable content kinds', async () => {
    const wrapper = await mount('explore')
    expect(
      wrapper.findAll('button').map((b) => b.text() || b.attributes('aria-label'))
    ).toEqual(['Mosaic', 'Reels', 'Widgets', 'Bots', 'Agents', 'Videos', 'Images'])
  })

  it('marks only the selected view as pressed', async () => {
    const wrapper = await mount('reels')
    const pressed = wrapper.findAll('button').filter((b) => b.attributes('aria-pressed') === 'true')
    expect(pressed.map((b) => b.text())).toEqual(['Reels'])
    expect(chip(wrapper, 'Reels').classes()).toContain('ring-accented')
    expect(chip(wrapper, 'Mosaic').classes()).not.toContain('ring-accented')
  })

  it('allows neither view to be pressed on the list page', async () => {
    const wrapper = await mount(null)
    expect(wrapper.findAll('button').filter((b) => b.attributes('aria-pressed') === 'true')).toHaveLength(0)
  })

  it('emits the picked view', async () => {
    const wrapper = await mount('explore')
    await chip(wrapper, 'Reels').trigger('click')
    expect(wrapper.emitted('update:modelValue')).toEqual([['reels']])
  })

  it('toggles content-kind chips independently', async () => {
    const wrapper = await mount('explore', ['widget'])
    expect(chip(wrapper, 'Widgets').attributes('aria-pressed')).toBe('true')
    expect(chip(wrapper, 'Images').attributes('aria-pressed')).toBe('false')

    await chip(wrapper, 'Images').trigger('click')
    expect(wrapper.emitted('update:kinds')).toEqual([[['widget', 'image']]])

    await chip(wrapper, 'Widgets').trigger('click')
    expect(wrapper.emitted('update:kinds')?.[1]).toEqual([[]])
  })

  it('exposes content-kind names via tooltip and aria-label only', async () => {
    const wrapper = await mount('explore')
    const tooltips = wrapper.findAllComponents({ name: 'UTooltip' })
    expect(tooltips.map((tt) => tt.props('text'))).toEqual([
      'Widgets',
      'Bots',
      'Agents',
      'Videos',
      'Images'
    ])
    for (const label of ['Widgets', 'Bots', 'Agents', 'Videos', 'Images']) {
      expect(chip(wrapper, label).text()).toBe('')
      expect(chip(wrapper, label).attributes('aria-label')).toBe(label)
    }
  })
})
