// The canvas's wire geometry: where each wire between two boxes on this screen is
// drawn. Pure computeds over plain refs, so no canvas needs mounting.
//
// The phone case is the one this file exists for. A phone (or any canvas under the
// minimum widget width) REFLOWS boxes into a stack whose positions come from the flow
// engine, not the boxes' fractions. The wire layer used to bail out there, so on a
// phone no wire was ever drawn.
import { describe, it, expect } from 'vitest'
import { ref } from 'vue'
import { createCanvasWires } from '~/widgets/dashboards/canvas/canvasWires'
import type { Rect } from '~/widgets/wireLines'
import type { Dashboard, Group, Widget, Workspace } from '~/composables/widgets/useDashboards'
import type { Link } from '~/widgets/db/linkDb'

const WIRE = "export function connect(ctx){ ctx.fromA('symbol', s => ctx.toB('symbol', s)) }"

const link = (over: Partial<Link> = {}): Link => ({
  id: 'L1',
  sourceWidgetId: 'a',
  targetWidgetId: 'b',
  title: 't',
  enabled: true,
  bidirectional: false,
  versions: [{ id: 'v1', prompt: 'p', code: WIRE, createdAt: 0 }],
  activeVersionId: 'v1',
  createdAt: 0,
  updatedAt: 0,
  ...over
} as Link)

const widget = (id: string, over: Partial<Widget> = {}): Widget =>
  ({ id, title: id, fx: 0, fy: 0, fw: 0.25, fh: 0.25, ...over } as Widget)

function setup(opts: {
  widgets: Widget[]
  groups?: Group[]
  reflow?: boolean
  rects?: [string, Rect][]
  links?: Link[]
}) {
  const dashboard = { id: 'd1', name: 'S', widgets: opts.widgets, groups: opts.groups ?? [] } as Dashboard
  return createCanvasWires({
    dashboard: () => dashboard,
    links: ref(opts.links ?? [link()]) as never,
    linkPick: { dragging: ref(false), sourceId: ref(null), pointer: ref({ x: 0, y: 0 }) } as never,
    workspaces: ref([{ id: 'ws', dashboards: [dashboard] } as Workspace]),
    byId: ref(new Map(opts.widgets.map((w) => [w.id, w]))),
    groups: ref(opts.groups ?? []),
    size: ref({ w: 1000, h: 800 }),
    reflow: ref(!!opts.reflow),
    reflowRects: ref(new Map(opts.rects ?? [])),
    canvasEl: ref(null),
    t: (k: string) => k
  })
}

describe('createCanvasWires — linkLines', () => {
  it('draws a wire between two boxes from their fractions on a desktop canvas', () => {
    const { linkLines } = setup({
      widgets: [widget('a', { fx: 0, fy: 0, fw: 0.2, fh: 0.25 }), widget('b', { fx: 0.6, fy: 0, fw: 0.2, fh: 0.25 })]
    })
    expect(linkLines.value).toHaveLength(1)
    const ln = linkLines.value[0]!
    // A's right edge is at 200px, B's left at 600px.
    expect(ln.x1).toBeCloseTo(204)
    expect(ln.x2).toBeCloseTo(596)
    expect(ln).toMatchObject({ live: true, ab: true, ba: false, targetId: 'b' })
  })

  describe('reflowed (a phone)', () => {
    // On a phone every box is full-width, at its fractions they would sit side by side.
    const widgets = [widget('a', { fx: 0, fy: 0, fw: 0.5 }), widget('b', { fx: 0.5, fy: 0, fw: 0.5 })]

    it('draws from the stack the boxes are actually shown in, not their fractions', () => {
      const { linkLines } = setup({
        widgets,
        reflow: true,
        rects: [['a', { x: 0, y: 0, w: 390, h: 300 }], ['b', { x: 0, y: 312, w: 390, h: 300 }]]
      })
      expect(linkLines.value).toHaveLength(1)
      const ln = linkLines.value[0]!
      // Stacked 12px apart: a seam on the gap between them, pointing down into B.
      expect(ln.seam).toBe(true)
      expect((ln.y1 + ln.y2) / 2).toBe(306)
      expect(ln.y2).toBeGreaterThan(ln.y1)
    })

    it('draws a line between boxes further apart in the stack', () => {
      const { linkLines } = setup({
        widgets,
        reflow: true,
        rects: [['a', { x: 0, y: 0, w: 390, h: 300 }], ['b', { x: 0, y: 624, w: 390, h: 300 }]]
      })
      const ln = linkLines.value[0]!
      expect(ln.seam).toBeUndefined()
      expect(ln.y1).toBeCloseTo(304)
      expect(ln.y2).toBeCloseTo(620)
    })

    it("anchors a grouped member to its group's slot in the stack", () => {
      const { linkLines } = setup({
        widgets: [widget('a'), widget('b', { groupId: 'g1' })],
        groups: [{ id: 'g1', fx: 0, fy: 0, fw: 1, fh: 1 } as Group],
        reflow: true,
        rects: [['a', { x: 0, y: 0, w: 390, h: 300 }], ['g1', { x: 0, y: 624, w: 390, h: 300 }]]
      })
      expect(linkLines.value[0]!.y2).toBeCloseTo(620)
    })

    it('skips an endpoint the stack has no slot for', () => {
      const { linkLines } = setup({ widgets, reflow: true, rects: [['a', { x: 0, y: 0, w: 390, h: 300 }]] })
      expect(linkLines.value).toEqual([])
    })
  })

  // A hidden widget keeps its slot so unhiding never overlaps, but draws nothing.
  it('draws no wire to a hidden widget', () => {
    const { linkLines } = setup({
      widgets: [widget('a', { fx: 0, fw: 0.2 }), widget('b', { fx: 0.6, fw: 0.2, hidden: true })]
    })
    expect(linkLines.value).toEqual([])
  })
})
