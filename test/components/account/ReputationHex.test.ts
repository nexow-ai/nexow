// The hexagon medallion every reputation surface renders badges through. What it
// promises is small and load-bearing: the tier/level it was handed becomes the
// `hex--<variant>` skin, the size token picks BOTH the box and the icon size (they
// are one entry in the table, so they can never drift apart), and the shine sweep
// is the visible difference between an earned badge and a locked one.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ReputationHex from '~/components/account/ReputationHex.vue'

type Variant = 'locked' | 'bronze' | 'silver' | 'gold' | 'platinum' | 'rare' | 'legend'
type Size = 'sm' | 'md' | 'lg' | 'xl'

const mount = (props: { icon: string, variant?: Variant, size?: Size }) =>
  mountSuspended(ReputationHex, { props })

describe('AccountReputationHex', () => {
  it('defaults to a locked medium medallion with no shine', async () => {
    const wrapper = await mount({ icon: 'i-lucide-award' })
    const host = wrapper.find('span.hex')
    expect(host.classes()).toContain('hex--locked')
    expect(host.classes()).toContain('size-11')
    // Locked badges must not sweep — the shine is what "earned" looks like.
    expect(wrapper.find('.hex-shine').exists()).toBe(false)
  })

  it('renders the icon it was handed at the size paired with the box', async () => {
    const wrapper = await mount({ icon: 'i-lucide-rocket', size: 'lg' })
    const icon = wrapper.find('[name="i-lucide-rocket"]')
    expect(icon.exists()).toBe(true)
    expect(icon.classes()).toContain('size-6')
    expect(wrapper.find('span.hex').classes()).toContain('size-14')
  })

  it('pairs every size token with its own icon size', async () => {
    const pairs: Array<[Size, string, string]> = [
      ['sm', 'size-7', 'size-3.5'],
      ['md', 'size-11', 'size-5'],
      ['lg', 'size-14', 'size-6'],
      ['xl', 'size-20', 'size-9']
    ]
    for (const [size, box, icon] of pairs) {
      const wrapper = await mount({ icon: 'i-lucide-award', size })
      expect(wrapper.find('span.hex').classes()).toContain(box)
      expect(wrapper.find('[name="i-lucide-award"]').classes()).toContain(icon)
    }
  })

  it('skins itself per tier and shines for every earned variant', async () => {
    const earned: Variant[] = ['bronze', 'silver', 'gold', 'platinum', 'rare', 'legend']
    for (const variant of earned) {
      const wrapper = await mount({ icon: 'i-lucide-award', variant })
      expect(wrapper.find('span.hex').classes()).toContain(`hex--${variant}`)
      const shine = wrapper.find('.hex-shine')
      expect(shine.exists()).toBe(true)
      // The sweep is decoration layered over the icon, never announced.
      expect(shine.attributes('aria-hidden')).toBe('true')
    }
  })
})
