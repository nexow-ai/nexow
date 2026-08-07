import { describe, it, expect, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { defineComponent, h } from 'vue'
import TierGate from '~/components/themes/TierGate.vue'
import TierMark from '~/components/themes/TierMark.vue'
import { setPremiumTier } from '~/billing/entitlements'

// The gate is the one component that has to be right about MONEY-adjacent state,
// so what's pinned here is the behaviour a wrong render would misrepresent:
//
//   · locked   → the shield exists, so a pick can't land silently, and the copy
//                says which plan buys it.
//   · owned    → NO shield, so the controls underneath are actually usable.
//   · ordered  → a Sponsor sees a Supporter gate as owned, never as locked.
//
// The visual side (hue, sweep, chip) is CSS and deliberately untested; what
// matters is that the tier the gate *names* is the tier the registry priced.

const slot = () => ({ default: () => h('button', { class: 'inner' }, 'pick me') })

describe('ThemesTierGate', () => {
  beforeEach(() => setPremiumTier('free'))

  it('locks a Supporter feature for a free account and says how to unlock it', async () => {
    const wrapper = await mountSuspended(TierGate, {
      props: { feature: 'canvasAurora' },
      slots: slot()
    })
    expect(wrapper.find('.tier-shield').exists()).toBe(true)
    expect(wrapper.text()).toContain('Supporter')
    expect(wrapper.text()).toContain('Unlock with Supporter')
    // The gated control is still rendered — a lock hides nothing.
    expect(wrapper.find('button.inner').exists()).toBe(true)
  })

  it('drops the shield once the plan covers it', async () => {
    setPremiumTier('supporter')
    const wrapper = await mountSuspended(TierGate, {
      props: { feature: 'canvasAurora' },
      slots: slot()
    })
    expect(wrapper.find('.tier-shield').exists()).toBe(false)
    expect(wrapper.text()).toContain('Included with your Supporter plan')
  })

  it('keeps a Sponsor feature locked for a Supporter', async () => {
    setPremiumTier('supporter')
    const wrapper = await mountSuspended(TierGate, {
      props: { feature: 'widgetHover' },
      slots: slot()
    })
    expect(wrapper.find('.tier-shield').exists()).toBe(true)
    expect(wrapper.text()).toContain('Unlock with Sponsor')
  })

  it('treats Sponsor as a superset — a Supporter gate is owned, not locked', async () => {
    setPremiumTier('sponsor')
    for (const feature of ['canvasAurora', 'widgetHover'] as const) {
      const wrapper = await mountSuspended(TierGate, { props: { feature }, slots: slot() })
      expect(wrapper.find('.tier-shield').exists()).toBe(false)
    }
  })

  it('names the tier from the registry, not from the caller', async () => {
    // `elevation` is priced at Supporter; the gate must say so without being told.
    const wrapper = await mountSuspended(TierGate, { props: { feature: 'elevation' }, slots: slot() })
    expect(wrapper.text()).toContain('Supporter')
    expect(wrapper.text()).not.toContain('Sponsor')
  })

  it('accepts an explicit tier for groups that aren’t one named feature', async () => {
    const wrapper = await mountSuspended(TierGate, { props: { tier: 'sponsor' }, slots: slot() })
    expect(wrapper.text()).toContain('Sponsor')
  })
})

describe('ThemesTierMark', () => {
  it('draws a distinct mark per tier, tinted with that tier’s hue', async () => {
    const seen = new Set<string>()
    for (const tier of ['free', 'supporter', 'sponsor', 'partner'] as const) {
      const wrapper = await mountSuspended(TierMark, { props: { tier } })
      const svg = wrapper.find('svg')
      expect(svg.exists()).toBe(true)
      expect(svg.classes()).toContain(`tier-mark--${tier}`)
      seen.add(svg.html())
    }
    expect(seen.size).toBe(4)
  })

  it('stops animating when asked (dense lists, a locked tile)', async () => {
    const live = await mountSuspended(TierMark, { props: { tier: 'sponsor' } })
    expect(live.find('svg').classes()).toContain('tier-mark--live')

    const still = await mountSuspended(TierMark, { props: { tier: 'sponsor', animated: false } })
    expect(still.find('svg').classes()).not.toContain('tier-mark--live')
  })

  it('gives each instance its own gradient id — a shared one would repaint the others', async () => {
    // Several marks share a page (the plans hero renders four in a row), and a
    // duplicate <linearGradient> id makes every later one take the first's fill.
    // They have to be mounted in ONE app for this to mean anything: useId()
    // counts per app instance, so two separate mounts would trivially collide.
    const Pair = defineComponent({
      render: () => h('div', [
        h(TierMark, { tier: 'sponsor' }),
        h(TierMark, { tier: 'sponsor' })
      ])
    })
    const wrapper = await mountSuspended(Pair)
    // The gem also derives its clip-path id from the same base, so two marks
    // contribute four ids — all of which have to be distinct.
    const ids = [...wrapper.html().matchAll(/id="(tier-grad-[^"]+)"/g)].map(m => m[1])
    expect(ids.length).toBe(4)
    expect(new Set(ids).size).toBe(ids.length)
  })
})
