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
//   * An arrowhead sits at each end the wire SENDS into, so a list driving a chart
//     and two widgets mirroring each other no longer draw the same stroke.
//   * Each delivery sends one pulse along the line, toward the widget it landed in.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import DashboardLinkLines from '~/components/dashboard/DashboardLinkLines.vue'
import { useWidgetBus, __resetWidgetBus } from '~/composables/links/useWidgetBus'
import { useLinks } from '~/composables/links/useLinks'
import type { WireLine } from '~/widgets/wireLines'

type Line = WireLine

const line = (over: Partial<Line> = {}): Line =>
  ({ id: 'l1', live: false, ab: false, ba: false, targetId: 'b', x1: 10, y1: 20, x2: 300, y2: 400, ...over })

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

  describe('direction', () => {
    it('puts a head at the target end of a wire that sends A → B', async () => {
      const wrapper = await mount({ lines: [line({ live: true, ab: true, x1: 0, y1: 0, x2: 100, y2: 0 })] })
      const heads = wrapper.findAll('path')

      expect(heads).toHaveLength(1)
      expect(heads[0]!.attributes('data-head')).toBe('b')
      // The tip is the line's end at the target's edge.
      expect(heads[0]!.attributes('d')).toMatch(/^M100 0L/)
    })

    it('puts a head at each end of a wire that sends both ways', async () => {
      const wrapper = await mount({ lines: [line({ live: true, ab: true, ba: true, x1: 0, y1: 0, x2: 100, y2: 0 })] })
      const ends = wrapper.findAll('path').map((p) => p.attributes('data-head'))

      expect(ends.sort()).toEqual(['a', 'b'])
      expect(wrapper.find('path[data-head="a"]').attributes('d')).toMatch(/^M0 0L/)
    })

    it('draws no head on a wire that carries nothing yet', async () => {
      const wrapper = await mount({ lines: [line()] })

      expect(wrapper.findAll('path')).toHaveLength(0)
    })
  })

  // Neighbours on a gapless screen: no line to draw, so a badge on their border.
  describe('seams', () => {
    const seam = (over: Partial<Line> = {}) => line({ seam: true, live: true, ab: true, x1: 94, y1: 50, x2: 106, y2: 50, ...over })

    it('draws a seam as a badge above the tiled boxes, not as a line behind them', async () => {
      const wrapper = await mount({ lines: [seam()] })
      const layers = svgs(wrapper)

      expect(layers).toHaveLength(1)
      expect(layers[0]!.classes()).toContain('z-[31]')
      expect(layers[0]!.classes()).toContain('pointer-events-none')
      expect(wrapper.findAll('line')).toHaveLength(0)
      const badge = wrapper.find('g[data-seam] circle')
      expect(badge.attributes('cx')).toBe('100')
      expect(badge.attributes('cy')).toBe('50')
    })

    it('keeps lines and seams on their own layers', async () => {
      const wrapper = await mount({ lines: [line({ id: 'far' }), seam({ id: 'near' })] })
      const [behind, above] = svgs(wrapper)

      expect(behind!.classes()).toContain('z-0')
      expect(behind!.find('g[data-wire="far"]').exists()).toBe(true)
      expect(above!.find('g[data-wire="near"]').exists()).toBe(true)
    })

    it('shows one chevron for a one-way wire and two for both ways', async () => {
      const one = await mount({ lines: [seam()] })
      expect(one.findAll('g[data-seam] path').map((p) => p.attributes('data-head'))).toEqual(['b'])

      const both = await mount({ lines: [seam({ ba: true })] })
      expect(both.findAll('g[data-seam] path').map((p) => p.attributes('data-head'))).toEqual(['b', 'a'])
    })

    it('rings the badge on delivery', async () => {
      __resetWidgetBus()
      useLinks().links.value = [
        { id: 'l1', sourceWidgetId: 'a', targetWidgetId: 'b', title: 't', enabled: true, bidirectional: false, versions: [], activeVersionId: null, createdAt: 0, updatedAt: 0 }
      ]
      const wrapper = await mount({ lines: [seam()] })
      useWidgetBus().emitFromLink('l1', 'B', 'symbol', 'AAPL')
      await nextTick()
      const ring = wrapper.find('circle.wire-seam-ping')

      expect(ring.exists()).toBe(true)
      expect(ring.attributes('cx')).toBe('100')
      expect(wrapper.find('circle.wire-pulse').exists()).toBe(false)
      __resetWidgetBus()
    })
  })

  describe('activity', () => {
    beforeEach(() => {
      __resetWidgetBus()
      useLinks().links.value = [
        { id: 'l1', sourceWidgetId: 'a', targetWidgetId: 'b', title: 't', enabled: true, bidirectional: true, versions: [], activeVersionId: null, createdAt: 0, updatedAt: 0 }
      ]
    })
    afterEach(() => {
      vi.useRealTimers()
      __resetWidgetBus()
    })

    // A screen you switch to isn't news: only deliveries after the layer mounted pulse.
    it('stays still until the wire delivers', async () => {
      const wrapper = await mount({ lines: [line({ live: true, ab: true })] })

      expect(wrapper.findAll('circle.wire-pulse')).toHaveLength(0)
    })

    it('runs a pulse from the source toward the target it delivered into', async () => {
      const wrapper = await mount({ lines: [line({ live: true, ab: true, x1: 10, y1: 20, x2: 300, y2: 400 })] })
      useWidgetBus().emitFromLink('l1', 'B', 'symbol', 'AAPL')
      await nextTick()
      const pulse = wrapper.find('circle.wire-pulse')

      expect(pulse.exists()).toBe(true)
      expect(pulse.attributes('cx')).toBe('10')
      expect(pulse.attributes('cy')).toBe('20')
      expect(pulse.attributes('style')).toContain('--wire-dx: 290px')
      expect(pulse.attributes('style')).toContain('--wire-dy: 380px')
    })

    it('runs it the other way for a delivery back into the source', async () => {
      const wrapper = await mount({ lines: [line({ live: true, ab: true, ba: true, x1: 10, y1: 20, x2: 300, y2: 400 })] })
      useWidgetBus().emitFromLink('l1', 'A', 'symbol', 'AAPL')
      await nextTick()
      const pulse = wrapper.find('circle.wire-pulse')

      expect(pulse.attributes('cx')).toBe('300')
      expect(pulse.attributes('style')).toContain('--wire-dx: -290px')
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
