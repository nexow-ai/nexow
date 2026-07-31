// Solana's three bars. The interesting part is not the geometry (it is copied from
// the brand kit) but the gradient ids: the source calls useId() per instance
// precisely because a hard-coded id makes every later mark on the page paint with
// the FIRST one's fill — the "two prices, one gradient" bug. The last test here is
// that incident, and it only reproduces with both marks inside one app, which is why
// it mounts a host component rather than two separate wrappers.

import { describe, it, expect } from 'vitest'
import { defineComponent, h } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import SolanaMark from '~/components/ui/SolanaMark.vue'

/** Gradient ids referenced by each bar's fill, in DOM order. */
function fillIds(svg: Element): string[] {
  return [...svg.querySelectorAll('path')]
    .map(p => p.getAttribute('fill') ?? '')
    .map(f => f.replace(/^url\(#/, '').replace(/\)$/, ''))
}

describe('SolanaMark', () => {
  it('renders the three bars in the official gradient', async () => {
    const wrapper = await mountSuspended(SolanaMark)
    expect(wrapper.findAll('path')).toHaveLength(3)
    const stops = wrapper.findAll('stop')
    expect(stops).toHaveLength(6)
    expect(stops[0]!.attributes('stop-color')).toBe('#00FFA3')
    expect(stops[1]!.attributes('stop-color')).toBe('#DC1FFF')
    // One sweep per bar, not one shared across all three.
    expect(wrapper.findAll('linearGradient')).toHaveLength(3)
  })

  it('keeps the mark wider than it is tall at any size', async () => {
    const small = await mountSuspended(SolanaMark)
    expect(small.find('svg').attributes('width')).toBe('14')
    expect(small.find('svg').attributes('height')).toBe('11')

    const big = await mountSuspended(SolanaMark, { props: { size: 40 } })
    expect(big.find('svg').attributes('width')).toBe('40')
    // 40 × 311.7 / 397.7, rounded — the brand aspect ratio, not a square.
    expect(big.find('svg').attributes('height')).toBe('31')
    expect(big.find('svg').attributes('viewBox')).toBe('0 0 397.7 311.7')
  })

  it('drops the gradient entirely in mono so a dense row inherits the text colour', async () => {
    const wrapper = await mountSuspended(SolanaMark, { props: { mono: true } })
    expect(wrapper.findAll('linearGradient')).toHaveLength(0)
    expect(wrapper.find('defs').exists()).toBe(false)
    expect(fillIds(wrapper.element)).toEqual(['currentColor', 'currentColor', 'currentColor'])
  })

  it('is decorative and never shrinks in a flex row', async () => {
    const wrapper = await mountSuspended(SolanaMark)
    const svg = wrapper.find('svg')
    expect(svg.attributes('aria-hidden')).toBe('true')
    expect(svg.attributes('focusable')).toBe('false')
    expect(svg.classes()).toContain('shrink-0')
  })

  it('gives every mark on the page its own gradient ids', async () => {
    const Pair = defineComponent({
      setup: () => () => h('div', [h(SolanaMark), h(SolanaMark)])
    })
    const wrapper = await mountSuspended(Pair)
    const svgs = wrapper.element.querySelectorAll('svg')
    expect(svgs).toHaveLength(2)

    const first = fillIds(svgs[0]!)
    const second = fillIds(svgs[1]!)
    // Six bars, six distinct ids: no mark borrows another's gradient.
    expect(new Set([...first, ...second]).size).toBe(6)

    // And each bar points at a gradient that exists inside its OWN svg.
    for (const [svg, ids] of [[svgs[0]!, first], [svgs[1]!, second]] as const) {
      const defined = [...svg.querySelectorAll('linearGradient')].map(g => g.getAttribute('id'))
      expect(defined).toEqual(ids)
    }
  })
})
