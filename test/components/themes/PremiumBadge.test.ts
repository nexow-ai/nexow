// The lock marker on a paid appearance control. Its two shapes are structurally
// different, not cosmetically:
//
//   chip   — stands alone and IS the route to the plans, so a lock is never a
//            dead end.
//   corner — overlays a swatch tile that is ALREADY a <button>. A nested button is
//            invalid HTML and a tooltip trigger inside a button fights the outer
//            control for hover, so this one is an inert <span> with a title and
//            lets the tile's own handler do the routing.
//
// Both carry the TIER's hue and mark: the lock has to say WHICH plan, or a
// Sponsor-only tile looks identical to a Supporter one.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import PremiumBadge from '~/components/themes/PremiumBadge.vue'
import { TIER_LOOKS } from '~/themes/tiers'

const { promptUpgrade } = vi.hoisted(() => ({ promptUpgrade: vi.fn() }))
mockNuxtImport('usePremiumUi', () => () => ({ promptUpgrade }))

const mount = (props: Record<string, unknown> = {}) =>
  mountSuspended(PremiumBadge, { props })

beforeEach(() => {
  vi.clearAllMocks()
})

describe('PremiumBadge', () => {
  describe('the chip', () => {
    it('is the default shape and names the tier it unlocks', async () => {
      const wrapper = await mount()

      expect(wrapper.find('button.premium-chip').exists()).toBe(true)
      expect(wrapper.text()).toContain('Supporter')
    })

    // A lock the user cannot act on is a dead end; this one goes to the plans.
    it('opens the plans when clicked', async () => {
      const wrapper = await mount()
      await wrapper.find('button.premium-chip').trigger('click')

      expect(promptUpgrade).toHaveBeenCalled()
    })

    // The chip usually sits inside a larger clickable row; its click is its own.
    it('keeps its click from the control around it', async () => {
      const outer = vi.fn()
      const wrapper = await mount()
      wrapper.element.addEventListener('click', outer)

      await wrapper.find('button.premium-chip').trigger('click')
      expect(outer).not.toHaveBeenCalled()
    })

    it('explains what the lock costs', async () => {
      const wrapper = await mount({ tier: 'sponsor' })

      expect(wrapper.findComponent({ name: 'UTooltip' }).props('text')).toBe('Unlock with Sponsor')
    })

    it('carries the tier mark, not a generic padlock', async () => {
      const wrapper = await mount({ tier: 'sponsor' })

      expect(wrapper.findComponent({ name: 'ThemesTierMark' }).props('tier')).toBe('sponsor')
    })
  })

  describe('the corner', () => {
    // Nested buttons are invalid HTML and steal hover from the tile they sit on.
    it('is inert, so the tile underneath keeps its click', async () => {
      const wrapper = await mount({ variant: 'corner' })

      expect(wrapper.find('button').exists()).toBe(false)
      expect(wrapper.find('span.premium-corner').exists()).toBe(true)
    })

    it('carries its hint as a title rather than a tooltip component', async () => {
      const wrapper = await mount({ variant: 'corner', tier: 'sponsor' })

      expect(wrapper.find('.premium-corner').attributes('title')).toBe('Unlock with Sponsor')
      expect(wrapper.findComponent({ name: 'UTooltip' }).exists()).toBe(false)
    })

    it('shows a padlock', async () => {
      const wrapper = await mount({ variant: 'corner' })

      expect(wrapper.find('[name="i-lucide-lock"]').exists()).toBe(true)
    })
  })

  // The hue is what distinguishes a Supporter lock from a Sponsor one at a glance.
  it.each(['free', 'supporter', 'sponsor', 'partner'] as const)('paints a %s lock in its own hue', async (tier) => {
    const chip = await mount({ tier })
    const corner = await mount({ variant: 'corner', tier })

    expect(chip.find('.premium-chip').attributes('style')).toContain(TIER_LOOKS[tier].accent)
    expect(corner.find('.premium-corner').attributes('style')).toContain(TIER_LOOKS[tier].accent)
  })
})
