// The canvas's connection layer. Pure presentation — the geometry is computed by
// DashboardCanvas — so what it owns is the VISUAL GRAMMAR, and each piece of it
// carries meaning:
//
//   * Resting lines sit BEHIND the widgets (z-0) and the drag line sits above
//     them (z-40); a routing line hidden behind a box would make the gesture
//     impossible to aim.
//   * A live link is solid and stronger, an idle one dashed and faint — that is
//     the only thing distinguishing a link that is firing from one that is off.
//   * Neither layer may catch a pointer: they span the whole canvas, so a single
//     missing pointer-events-none makes every widget under them unclickable.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import DashboardLinkLines from '~/components/dashboard/DashboardLinkLines.vue'

type Line = { id: string, live: boolean, x1: number, y1: number, x2: number, y2: number }

const line = (over: Partial<Line> = {}): Line =>
  ({ id: 'l1', live: false, x1: 10, y1: 20, x2: 300, y2: 400, ...over })

const mount = (props: { lines?: Line[], dragLine?: Line | null } = {}) =>
  mountSuspended(DashboardLinkLines, {
    props: { lines: [], dragLine: null, ...props }
  })

const svgs = (w: Awaited<ReturnType<typeof mount>>) => w.findAll('svg')

describe('DashboardLinkLines', () => {
  // An empty <svg> spanning the canvas is a pointer trap waiting for a regression
  // in the pointer-events class; not rendering it at all is safer.
  it('renders nothing on a canvas with no links and no drag', async () => {
    const wrapper = await mount()

    expect(svgs(wrapper)).toHaveLength(0)
  })

  describe('resting connections', () => {
    it('draws one line per link, at the geometry it was given', async () => {
      const wrapper = await mount({
        lines: [line({ id: 'a' }), line({ id: 'b', x1: 5, y1: 5, x2: 50, y2: 60 })]
      })
      const drawn = wrapper.findAll('line')

      expect(drawn).toHaveLength(2)
      expect(drawn[0]!.attributes('x1')).toBe('10')
      expect(drawn[0]!.attributes('y2')).toBe('400')
      expect(drawn[1]!.attributes('x2')).toBe('50')
    })

    // Solid and stronger vs dashed and faint is the ONLY signal that a link is
    // currently firing.
    it('draws a live link solid and an idle one dashed', async () => {
      const wrapper = await mount({
        lines: [line({ id: 'live', live: true }), line({ id: 'idle', live: false })]
      })
      const [live, idle] = wrapper.findAll('line')

      expect(live!.attributes('stroke-dasharray')).toBe('0')
      expect(live!.attributes('stroke-opacity')).toBe('0.35')
      expect(idle!.attributes('stroke-dasharray')).toBe('4 4')
      expect(idle!.attributes('stroke-opacity')).toBe('0.15')
    })

    // Behind the boxes: a line drawn over the widgets would cut across their
    // content.
    it('sits behind the widgets', async () => {
      const wrapper = await mount({ lines: [line()] })

      expect(svgs(wrapper)[0]!.classes()).toContain('z-0')
    })

    it('takes its colour from the theme accent', async () => {
      const wrapper = await mount({ lines: [line()] })

      expect(svgs(wrapper)[0]!.classes()).toContain('text-primary')
      expect(wrapper.find('line').attributes('stroke')).toBe('currentColor')
    })
  })

  describe('the drag line', () => {
    it('appears only while a link is being routed', async () => {
      const idle = await mount({ lines: [line()] })
      expect(idle.findAll('circle')).toHaveLength(0)

      const routing = await mount({ dragLine: line() })
      expect(routing.findAll('line')).toHaveLength(1)
    })

    // The cursor end gets a dot so the drop target is unambiguous at the moment
    // of release.
    it('marks the cursor end with a dot', async () => {
      const wrapper = await mount({ dragLine: line({ x2: 250, y2: 180 }) })
      const dot = wrapper.find('circle')

      expect(dot.attributes('cx')).toBe('250')
      expect(dot.attributes('cy')).toBe('180')
    })

    // Behind the boxes it would vanish under whatever the user is aiming at.
    it('sits above the resting lines and the widgets', async () => {
      const wrapper = await mount({ lines: [line()], dragLine: line() })

      expect(svgs(wrapper)[0]!.classes()).toContain('z-0')
      expect(svgs(wrapper)[1]!.classes()).toContain('z-40')
    })

    it('is heavier and more opaque than a resting line', async () => {
      const wrapper = await mount({ dragLine: line() })
      const drag = wrapper.find('line')

      expect(drag.attributes('stroke-width')).toBe('2')
      expect(drag.attributes('stroke-opacity')).toBe('0.7')
    })

    // Routing can start from a canvas with no links at all.
    it('draws on its own without any resting lines', async () => {
      const wrapper = await mount({ dragLine: line() })

      expect(svgs(wrapper)).toHaveLength(1)
      expect(svgs(wrapper)[0]!.classes()).toContain('z-40')
    })
  })

  // Both layers span the whole canvas; one missing class makes every widget
  // under them unclickable.
  it('lets every pointer through to the canvas', async () => {
    const wrapper = await mount({ lines: [line()], dragLine: line() })

    for (const svg of svgs(wrapper)) {
      expect(svg.classes()).toContain('pointer-events-none')
    }
  })

  // Ports sit on a widget's edge, so a line's endpoint can legitimately fall
  // outside the canvas box.
  it('does not clip a line that leaves the canvas box', async () => {
    const wrapper = await mount({ lines: [line({ x1: -20, y2: 9999 })] })

    expect(svgs(wrapper)[0]!.classes()).toContain('overflow-visible')
  })
})
