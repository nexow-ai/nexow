// The celebration mark behind a badge unlock / detail hero. It is decorative, but
// it is not interchangeable: each tier gets its OWN motif (ember arcs, gleam rays,
// star burst, orbits, crown flare), so a legendary medal can never be mistaken for
// a bronze one at a glance. The two states worth pinning down are `locked` — which
// must stay quiet: shared arcs only, no third ring, no sparks — and
// `celebrating: false`, which is how the detail view reuses the same mark without
// the party. Gradient ids are per-variant so two bursts on one page don't collide.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import BadgeBurstSvg from '~/components/account/BadgeBurstSvg.vue'

type Variant = 'locked' | 'bronze' | 'silver' | 'gold' | 'rare' | 'legend'

const mount = (props: { variant?: Variant, celebrating?: boolean } = {}) =>
  mountSuspended(BadgeBurstSvg, { props })

describe('AccountBadgeBurstSvg', () => {
  it('defaults to a live gold burst', async () => {
    const wrapper = await mount()
    const svg = wrapper.find('svg')
    expect(svg.classes()).toContain('burst--gold')
    expect(svg.classes()).toContain('burst--live')
    expect(svg.attributes('aria-hidden')).toBe('true')
    expect(wrapper.find('.motif-gold').exists()).toBe(true)
  })

  it('gives every tier its own motif and no other', async () => {
    const motifs: Array<[Variant, string]> = [
      ['bronze', 'motif-bronze'],
      ['silver', 'motif-silver'],
      ['gold', 'motif-gold'],
      ['rare', 'motif-rare'],
      ['legend', 'motif-legend']
    ]
    for (const [variant, motif] of motifs) {
      const wrapper = await mount({ variant })
      expect(wrapper.find(`.${motif}`).exists()).toBe(true)
      // The motifs are v-if/v-else-if branches — exactly one may be drawn.
      expect(wrapper.findAll('.motif')).toHaveLength(1)
      // ...and the shared "no motif" arcs belong to locked alone.
      expect(wrapper.find('.burst-orbit').exists()).toBe(false)
    }
  })

  it('keeps the locked badge quiet: shared arcs, two rings, no sparks', async () => {
    const wrapper = await mount({ variant: 'locked' })
    expect(wrapper.find('.motif').exists()).toBe(false)
    expect(wrapper.find('.burst-orbit').exists()).toBe(true)
    // The outermost ring and the sparks are the "earned" flourish.
    expect(wrapper.find('.ring-c').exists()).toBe(false)
    expect(wrapper.findAll('.ring')).toHaveLength(2)
    expect(wrapper.findAll('.spark')).toHaveLength(0)
    expect(wrapper.find('svg').classes()).toContain('burst--locked')
  })

  it('drops the sparks when it is showing rather than celebrating', async () => {
    const live = await mount({ variant: 'gold', celebrating: true })
    expect(live.findAll('.spark').length).toBeGreaterThan(0)

    const still = await mount({ variant: 'gold', celebrating: false })
    expect(still.findAll('.spark')).toHaveLength(0)
    // Without burst--live none of the keyframed rules apply.
    expect(still.find('svg').classes()).not.toContain('burst--live')
    // The static structure is still there — this is the detail-view hero.
    expect(still.findAll('.ring')).toHaveLength(3)
    expect(still.find('.motif-gold').exists()).toBe(true)
  })

  it('scales the spark field with prestige', async () => {
    const gold = await mount({ variant: 'gold' })
    const rare = await mount({ variant: 'rare' })
    const legend = await mount({ variant: 'legend' })
    expect(gold.findAll('.spark')).toHaveLength(8)
    expect(rare.findAll('.spark')).toHaveLength(8)
    // Legend is the densest field — it is the loudest moment in the app.
    expect(legend.findAll('.spark')).toHaveLength(10)
    // Each spark carries its own stagger so they don't fire as one flash.
    const delays = legend.findAll('.spark').map((s) => s.attributes('style') ?? '')
    expect(new Set(delays).size).toBeGreaterThan(1)
    expect(delays[0]).toContain('--spark-delay')
  })

  it('namespaces its gradients per variant so two bursts cannot collide', async () => {
    const rare = await mount({ variant: 'rare' })
    expect(rare.find('#burst-glow-rare').exists()).toBe(true)
    expect(rare.find('#burst-ring-rare').exists()).toBe(true)
    expect(rare.find('.burst-glow').attributes('fill')).toBe('url(#burst-glow-rare)')

    const bronze = await mount({ variant: 'bronze' })
    expect(bronze.find('#burst-glow-bronze').exists()).toBe(true)
    expect(bronze.find('#burst-glow-rare').exists()).toBe(false)
    // Palette follows the variant: bronze's warm core, not the gold default.
    expect(bronze.find('.burst-core').attributes('fill')).toBe('#cd9a67')
  })

  it('sharpens the core diamond and widens the star for legend', async () => {
    const gold = await mount({ variant: 'gold' })
    const legend = await mount({ variant: 'legend' })
    expect(gold.find('.burst-core').attributes('points')).toBe('50,34 62,50 50,66 38,50')
    expect(legend.find('.burst-core').attributes('points')).toBe('50,30 66,50 50,70 34,50')

    // starPoints(count, inner, outer) emits 2 points per arm: 8 arms vs 12.
    const goldStar = gold.find('.gold-star').attributes('points') ?? ''
    const legendStar = legend.find('.legend-star').attributes('points') ?? ''
    expect(goldStar.split(' ')).toHaveLength(16)
    expect(legendStar.split(' ')).toHaveLength(24)
    // First arm points straight up from the centre (angle -90°).
    expect(goldStar.startsWith('50.00,16.00')).toBe(true)
  })

  it('draws the rare constellation as dots joined by a closed path', async () => {
    const wrapper = await mount({ variant: 'rare' })
    expect(wrapper.findAll('.star-dot')).toHaveLength(6)
    const line = wrapper.find('.constellation-line')
    expect(line.exists()).toBe(true)
    expect(line.attributes('d')).toContain('Z')
    expect(wrapper.find('.orbit-a').exists()).toBe(true)
    expect(wrapper.find('.orbit-b').exists()).toBe(true)
  })
})
