// The Phantom ghost. It has exactly two promises: it scales to whatever the call
// site asks for, and `mono` hands the fill to the host's colour so a disabled or
// coloured button doesn't end up with an active-looking brand purple sitting in it.
// Both are checked here, plus the decorative-icon contract (aria-hidden +
// focusable="false") — the mark always sits next to its own text label, so a
// screen reader announcing "image" beside "Connect Phantom" would be noise.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import PhantomMark from '~/components/ui/PhantomMark.vue'

const PHANTOM_PURPLE = '#AB9FF2'

describe('PhantomMark', () => {
  it('draws the ghost at the default 14px square, in Phantom purple', async () => {
    const wrapper = await mountSuspended(PhantomMark)
    const svg = wrapper.find('svg')
    expect(svg.attributes('width')).toBe('14')
    expect(svg.attributes('height')).toBe('14')
    expect(svg.attributes('viewBox')).toBe('0 0 512 512')
    expect(wrapper.find('path').attributes('fill')).toBe(PHANTOM_PURPLE)
  })

  it('scales both edges together — the ghost is square', async () => {
    const wrapper = await mountSuspended(PhantomMark, { props: { size: 32 } })
    const svg = wrapper.find('svg')
    expect(svg.attributes('width')).toBe('32')
    expect(svg.attributes('height')).toBe('32')
  })

  it('hands the fill to the host colour in mono', async () => {
    const wrapper = await mountSuspended(PhantomMark, { props: { mono: true } })
    expect(wrapper.find('path').attributes('fill')).toBe('currentColor')
    expect(wrapper.html()).not.toContain(PHANTOM_PURPLE)
  })

  it('is decorative: hidden from assistive tech and out of the tab order', async () => {
    const wrapper = await mountSuspended(PhantomMark)
    const svg = wrapper.find('svg')
    expect(svg.attributes('aria-hidden')).toBe('true')
    expect(svg.attributes('focusable')).toBe('false')
    // Never allowed to shrink inside a flex button row.
    expect(svg.classes()).toContain('shrink-0')
  })

  it('keeps one path — the whole glyph is a single shape', async () => {
    const wrapper = await mountSuspended(PhantomMark)
    expect(wrapper.findAll('path')).toHaveLength(1)
  })
})
