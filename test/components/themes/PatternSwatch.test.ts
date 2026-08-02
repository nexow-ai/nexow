// A pick-me tile for one canvas pattern. Its preview is the REAL pattern CSS from
// main.css at a small cell size — not a hand-drawn approximation — so the only
// thing this component decides is the cell size, and that decision matters: the
// wide-repeat patterns (rings, topo) previewed at the default 8px show a fraction
// of one motif and read as a flat field.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import PatternSwatch from '~/components/themes/PatternSwatch.vue'

const BASE = {
  pattern: 'dots' as const,
  label: 'Dots',
  selected: false,
  locked: false,
  tier: 'free' as const
}

const mount = (props: Record<string, unknown> = {}) =>
  mountSuspended(PatternSwatch, { props: { ...BASE, ...props } })

const preview = (w: Awaited<ReturnType<typeof mount>>) => w.find('.canvas-grid')

describe('PatternSwatch', () => {
  it('previews with the pattern\'s own canvas class', async () => {
    const wrapper = await mount({ pattern: 'circuit' })

    expect(preview(wrapper).classes()).toContain('canvas-pattern--circuit')
  })

  it('labels the tile for sighted users and screen readers alike', async () => {
    const wrapper = await mount({ label: 'Circuit' })

    expect(wrapper.text()).toContain('Circuit')
    expect(wrapper.find('button').attributes('aria-label')).toBe('Circuit')
  })

  it('reports the selection as a pressed state', async () => {
    const off = await mount()
    expect(off.find('button').attributes('aria-pressed')).toBe('false')

    const on = await mount({ selected: true })
    expect(on.find('button').attributes('aria-pressed')).toBe('true')
    expect(preview(on).classes()).toContain('border-primary')
  })

  it('reports a pick', async () => {
    const wrapper = await mount()
    await wrapper.find('button').trigger('click')

    expect(wrapper.emitted('select')).toHaveLength(1)
  })

  // A locked tile still emits — the parent routes the pick to the plans, so the
  // lock must not swallow the click and leave a dead tile.
  it('still reports a pick when locked', async () => {
    const wrapper = await mount({ locked: true, tier: 'sponsor' })
    await wrapper.find('button').trigger('click')

    expect(wrapper.emitted('select')).toHaveLength(1)
  })

  describe('the lock', () => {
    it('marks a locked tile with its tier', async () => {
      const wrapper = await mount({ locked: true, tier: 'sponsor' })
      const badge = wrapper.findComponent({ name: 'ThemesPremiumBadge' })

      expect(badge.props('variant')).toBe('corner')
      expect(badge.props('tier')).toBe('sponsor')
      expect(preview(wrapper).classes()).toContain('opacity-60')
    })

    it('leaves an unlocked tile clean', async () => {
      const wrapper = await mount()

      expect(wrapper.findComponent({ name: 'ThemesPremiumBadge' }).exists()).toBe(false)
      expect(preview(wrapper).classes()).not.toContain('opacity-60')
    })
  })

  describe('the cell size', () => {
    // The wide repeats need a bigger cell or a single tile shows a fraction of one
    // motif — which is indistinguishable from a flat field.
    it.each([
      ['rings', '3px'],
      ['topo', '1.6px'],
      ['circuit', '4px'],
      ['diamonds', '10px']
    ] as const)('previews %s at %s', async (pattern, cell) => {
      const wrapper = await mount({ pattern })

      expect(preview(wrapper).attributes('style')).toContain(`--nexow-canvas-cell: ${cell}`)
    })

    it('uses the tight default for everything else', async () => {
      const wrapper = await mount({ pattern: 'grid' })

      expect(preview(wrapper).attributes('style')).toContain('--nexow-canvas-cell: 8px')
    })
  })

  // Noise paints no element background, so the CSS class alone previews nothing —
  // the tile has to draw its own grain.
  it('draws noise itself, since its class paints no background', async () => {
    const noise = await mount({ pattern: 'noise' })
    expect(noise.find('.canvas-noise').exists()).toBe(true)

    const dots = await mount({ pattern: 'dots' })
    expect(dots.find('.canvas-noise').exists()).toBe(false)
  })
})
