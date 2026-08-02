// The hover card behind a catalog facet chip. It exists because UTooltip
// truncates — it is built for short labels — and a facet's value is the full
// description of what that filter actually selects. So the assertion that matters
// is that the description is present in full, and that the card is a hover
// POPOVER rather than a tooltip.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import CatalogFacetHint from '~/components/connections/CatalogFacetHint.vue'

const LONG = 'Venues you can reach straight from the browser, with no proxy in between — they send the CORS headers that make that possible.'

const mount = (props: Record<string, unknown> = {}) =>
  mountSuspended(CatalogFacetHint, {
    props: { label: 'Browser-direct', description: LONG, ...props },
    slots: { default: '<button>Browser-direct</button>' }
  })

const popover = (w: Awaited<ReturnType<typeof mount>>) => w.findComponent({ name: 'UPopover' })

describe('CatalogFacetHint', () => {
  it('wraps the chip it was given', async () => {
    const wrapper = await mount()

    expect(wrapper.find('button').text()).toBe('Browser-direct')
  })

  // The whole reason it is not a UTooltip: the description must not truncate.
  it('shows the label and the full description', async () => {
    const wrapper = await mount()

    expect(wrapper.text()).toContain('Browser-direct')
    expect(wrapper.text()).toContain(LONG)
  })

  it('opens on hover, with a delay so it does not flash while scanning the row', async () => {
    const wrapper = await mount()

    expect(popover(wrapper).props('mode')).toBe('hover')
    expect(popover(wrapper).props('openDelay')).toBe(300)
    expect(popover(wrapper).props('closeDelay')).toBe(100)
  })

  // Hover does not exist on a phone; without this the facet has no explanation
  // there at all.
  it('is reachable by touch', async () => {
    const wrapper = await mount()

    expect(popover(wrapper).props('enableTouch')).toBe(true)
  })

  it('hangs below the chip, aligned to its leading edge', async () => {
    const wrapper = await mount()

    expect(popover(wrapper).props('content')).toEqual({
      side: 'bottom',
      align: 'start',
      sideOffset: 6
    })
  })

  describe('the optional trimmings', () => {
    it('shows the icon when the facet has one', async () => {
      const wrapper = await mount({ icon: 'i-lucide-globe' })

      expect(wrapper.find('[name="i-lucide-globe"]').exists()).toBe(true)
    })

    it('renders without an icon', async () => {
      const wrapper = await mount()

      expect(wrapper.find('.text-primary').exists()).toBe(false)
    })

    // The count is what turns "what is this filter?" into "is it worth clicking?"
    it('shows how many venues match', async () => {
      const wrapper = await mount({ count: 12 })

      expect(wrapper.text()).toContain('12')
    })

    // Zero is a meaningful answer — the facet is present but empty — so it must
    // not be swallowed as falsy.
    it('shows a zero count rather than hiding it', async () => {
      const wrapper = await mount({ count: 0 })

      expect(wrapper.text()).toContain('0')
    })

    it('omits the count when there is none to show', async () => {
      const wrapper = await mount()

      expect(wrapper.find('.tabular-nums').exists()).toBe(false)
    })
  })
})
