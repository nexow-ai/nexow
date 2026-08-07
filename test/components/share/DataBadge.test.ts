// The "is this refreshing or frozen?" chip on every data-bearing tile of a shared
// dashboard. It is an honesty marker, not decoration: a visitor looking at a
// price has to be able to tell whether it is current or was captured whenever the
// owner last published. Getting that wrong in the "looks live but isn't"
// direction is the failure that matters.
//
// Static widgets carry no chip at all — there is no data claim to make about
// them, and a chip would imply there is.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import DataBadge from '~/components/share/DataBadge.vue'
import type { WidgetShareMode } from '~/types/sharedScreens'

const mount = (props: {
  mode: WidgetShareMode
  snapshotDate?: string
  venues?: string
  overlay?: boolean
}) => mountSuspended(DataBadge, { props })

describe('DataBadge', () => {
  describe('a live widget', () => {
    it('says Live and pulses', async () => {
      const wrapper = await mount({ mode: 'live' })

      expect(wrapper.text()).toBe('Live')
      expect(wrapper.find('.animate-ping').exists()).toBe(true)
      expect(wrapper.find('span').classes()).toContain('text-success')
    })

    it('explains that the data refreshes while you watch', async () => {
      const wrapper = await mount({ mode: 'live' })

      expect(wrapper.attributes('title')).toBe('This widget fetches its data live — it refreshes while you watch.')
    })

    // The venue list belongs to the frozen story; a live chip has no capture to
    // attribute.
    it('ignores venues and a snapshot date', async () => {
      const wrapper = await mount({ mode: 'live', venues: 'Binance', snapshotDate: '1 Aug 2026' })

      expect(wrapper.text()).toBe('Live')
      expect(wrapper.attributes('title')).not.toContain('Binance')
    })
  })

  describe('a snapshot widget', () => {
    // The date IS the warning — "Snapshot" alone doesn't say how stale.
    it('dates the capture and shows a camera', async () => {
      const wrapper = await mount({ mode: 'snapshot', snapshotDate: '1 Aug 2026' })

      expect(wrapper.text()).toContain('Snapshot')
      expect(wrapper.text()).toContain('1 Aug 2026')
      expect(wrapper.find('[name="i-lucide-camera"]').exists()).toBe(true)
      expect(wrapper.find('span').classes()).toContain('text-warning')
    })

    it('does not pulse — nothing is arriving', async () => {
      const wrapper = await mount({ mode: 'snapshot', snapshotDate: '1 Aug 2026' })

      expect(wrapper.find('.animate-ping').exists()).toBe(false)
    })

    it('explains that the data is frozen', async () => {
      const wrapper = await mount({ mode: 'snapshot' })

      expect(wrapper.attributes('title')).toBe('Frozen data — captured when the owner last published this dashboard.')
    })

    // Naming the venues tells the visitor WHY it is frozen: those need the
    // owner's keys.
    it('names the venues behind the freeze when it knows them', async () => {
      const wrapper = await mount({ mode: 'snapshot', venues: 'Binance, Kraken' })

      expect(wrapper.attributes('title')).toBe('Frozen data from Binance, Kraken — captured when the owner last published this dashboard.')
    })

    // A row published before capture dates were stored still renders rather than
    // showing "Snapshot · undefined".
    it('renders without a date rather than printing undefined', async () => {
      const wrapper = await mount({ mode: 'snapshot' })

      expect(wrapper.text()).not.toContain('undefined')
    })
  })

  // No data, no claim — and a chip on a purely visual tile would imply one.
  it('renders nothing for a static widget', async () => {
    const wrapper = await mount({ mode: 'static' })

    expect(wrapper.find('span').exists()).toBe(false)
  })

  describe('over a headerless tile', () => {
    // Floating over live widget content, a transparent chip is unreadable.
    it('takes a solid backing when it overlays content', async () => {
      const wrapper = await mount({ mode: 'live', overlay: true })

      expect(wrapper.find('span').classes()).toContain('bg-default/90')
    })

    it('stays transparent inside a header row', async () => {
      const wrapper = await mount({ mode: 'live' })

      expect(wrapper.find('span').classes()).toContain('bg-transparent')
    })
  })

  // Dragging a selection across a dashboard should not highlight the chips.
  it('is not selectable text', async () => {
    const wrapper = await mount({ mode: 'live' })

    expect(wrapper.find('span').classes()).toContain('select-none')
  })
})
