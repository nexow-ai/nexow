// One output "station" in the mission-control rail — where a bot's signals go.
//
// The whole point of this component is HONESTY about what runs today. Inbox and
// Widgets are live and light up when a signal lands; Telegram / Webhook /
// Database are roadmap. A roadmap station that looked live — solid border, full
// opacity, or worse, pulsing — would be a promise the executor cannot keep.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import BotOutputNode from '~/components/bots/mission-control/BotOutputNode.vue'

const mount = (props: { icon?: string, label?: string, live: boolean, pulsing?: boolean }) =>
  mountSuspended(BotOutputNode, {
    props: { icon: 'i-lucide-inbox', label: 'Inbox', ...props }
  })

const station = (w: Awaited<ReturnType<typeof mount>>) => w.find('.station')

describe('BotOutputNode', () => {
  it('names the station and shows its icon', async () => {
    const wrapper = await mount({ icon: 'i-lucide-webhook', label: 'Webhook', live: false })

    expect(wrapper.text()).toContain('Webhook')
    expect(wrapper.find('[name="i-lucide-webhook"]').exists()).toBe(true)
  })

  describe('a live station', () => {
    it('reads as active and carries no roadmap badge', async () => {
      const wrapper = await mount({ live: true })

      expect(station(wrapper).classes()).toContain('is-live')
      expect(wrapper.text()).not.toContain('Soon')
      expect(wrapper.find('.opacity-55').exists()).toBe(false)
    })

    // The flash is how you see WHICH station a signal just went to.
    it('flashes when a signal lands', async () => {
      const wrapper = await mount({ live: true, pulsing: true })

      expect(station(wrapper).classes()).toContain('is-pulsing')
    })

    it('sits quiet the rest of the time', async () => {
      const wrapper = await mount({ live: true })

      expect(station(wrapper).classes()).not.toContain('is-pulsing')
    })
  })

  describe('a roadmap station', () => {
    // Dimmed, dashed and badged: three separate signals that nothing is wired up.
    it('says Soon and reads as inactive', async () => {
      const wrapper = await mount({ live: false })

      expect(wrapper.text()).toContain('Soon')
      expect(station(wrapper).classes()).toContain('is-soon')
      expect(wrapper.find('.opacity-55').exists()).toBe(true)
    })

    // A roadmap station that pulsed would claim a delivery that never happened.
    it('never flashes, even if something asks it to', async () => {
      const wrapper = await mount({ live: false, pulsing: true })

      expect(station(wrapper).classes()).toContain('is-soon')
      expect(station(wrapper).classes()).not.toContain('is-live')
    })
  })
})
