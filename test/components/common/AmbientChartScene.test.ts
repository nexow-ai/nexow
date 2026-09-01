// The scene renderer: every kind in the library must actually produce marks —
// a branch that silently renders an empty <svg> would pass typecheck and ship a
// blank background for one thirteenth of all rolls. Also pins the decoration
// contract: pointer-transparent and hidden from the accessibility tree.

import { describe, expect, it } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import AmbientChartScene from '~/components/common/AmbientChartScene.vue'
import { CHART_SCENE_KINDS } from '~/utils/dashboard/chartScenes'

describe('AmbientChartScene', () => {
  it('renders visible marks for every kind in the library', async () => {
    for (const kind of CHART_SCENE_KINDS) {
      const wrapper = await mountSuspended(AmbientChartScene, { props: { kind } })
      if (kind === 'cube') {
        // The one CSS-3D scene: six faces, each carrying its mini bar chart.
        expect(wrapper.findAll('.scene-cube__face'), kind).toHaveLength(6)
        expect(wrapper.findAll('.scene-cube__bar').length, kind).toBeGreaterThan(0)
      } else {
        const svg = wrapper.find('svg')
        expect(svg.exists(), kind).toBe(true)
        const marks = svg.findAll('rect, line, circle, ellipse, polyline, polygon, path')
        expect(marks.length, `${kind} draws nothing`).toBeGreaterThan(2)
      }
      wrapper.unmount()
    }
  })

  it('stays decoration: pointer-transparent and aria-hidden', async () => {
    const wrapper = await mountSuspended(AmbientChartScene, { props: { kind: 'candles' } })
    const root = wrapper.find('.ambient-scene')
    expect(root.attributes('aria-hidden')).toBe('true')
    expect(root.classes()).toContain('pointer-events-none')
  })

  it('honours a pre-rolled scene instead of rolling its own', async () => {
    const scene = {
      kind: 'bars' as const,
      colorA: '#3b82f6',
      colorB: '#f97316',
      dur: 8,
      bars: [0.2, 0.9, 0.5]
    }
    const wrapper = await mountSuspended(AmbientChartScene, { props: { scene } })
    expect(wrapper.findAll('rect')).toHaveLength(3)
    expect(wrapper.find('.ambient-scene').attributes('style')).toContain('#3b82f6')
  })
})
