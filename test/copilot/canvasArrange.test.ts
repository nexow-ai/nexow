// @vitest-environment node
import { describe, it, expect, vi } from 'vitest'
import { applyMoves, planArrange, screenBoxes, type ArrangeBox } from '~/copilot/canvasArrange'
import { makeAppToolExecutor } from '~/copilot/copilotAppTools'
import { coarsePlace, APP_TOOL_PLACE, isAppTool } from '~/copilot/appActions'
import { formatAppState } from '~/copilot/appStateSummary'

const b = (id: string, fx: number, fy: number, fw = 0.2, fh = 0.2, kind: ArrangeBox['kind'] = 'element', locked = false): ArrangeBox => ({ id, kind, fx, fy, fw, fh, ...(locked ? { locked } : {}) })
const at = (p: ReturnType<typeof planArrange>, id: string) => p.moves.find((m) => m.id === id)!

describe('planArrange', () => {
  it('rejects an unknown op', () => {
    expect(planArrange([b('a', 0, 0)], { op: 'wobble' }).warnings[0]).toMatch(/needs op/)
  })

  it('aligns to the selection edge, leaving unnamed boxes alone', () => {
    const boxes = [b('a', 0.1, 0.1), b('b', 0.5, 0.4), b('c', 0.8, 0.8)]
    const p = planArrange(boxes, { op: 'align', ids: ['a', 'b'], edge: 'left' })
    expect(at(p, 'b').fx).toBeCloseTo(0.1)
    expect(p.moves.map((m) => m.id)).toEqual(['b'])
  })

  it('centres on an axis and right-aligns using each box width', () => {
    const boxes = [b('a', 0.1, 0.1, 0.2), b('b', 0.5, 0.4, 0.4)]
    expect(at(planArrange(boxes, { op: 'align', ids: ['a', 'b'], edge: 'right' }), 'a').fx).toBeCloseTo(0.7)
    expect(at(planArrange(boxes, { op: 'align', ids: ['a', 'b'], edge: 'center_y' }), 'a').fy).toBeCloseTo(0.25)
  })

  it('distributes with equal gaps and fixed ends', () => {
    const boxes = [b('a', 0.0, 0.1), b('b', 0.1, 0.1), b('c', 0.8, 0.1)]
    const p = planArrange(boxes, { op: 'distribute', ids: ['a', 'b', 'c'], axis: 'x' })
    expect(at(p, 'b').fx).toBeCloseTo(0.4)
    expect(p.moves.find((m) => m.id === 'a')).toBeUndefined()
  })

  it('lays a row in the order given, vertically centred in its region, shrinking on overflow', () => {
    const boxes = [b('a', 0.5, 0.5, 0.4), b('b', 0.1, 0.1, 0.4), b('c', 0.3, 0.3, 0.4)]
    const p = planArrange(boxes, { op: 'row', ids: ['c', 'a', 'b'], region: { x: 0.1, y: 0.7, w: 0.8, h: 0.2 }, gap: 0.02 })
    const c = at(p, 'c')
    const a = at(p, 'a')
    const bb = at(p, 'b')
    expect(c.fx).toBeCloseTo(0.1)
    expect(a.fx).toBeGreaterThan(c.fx + c.fw)
    expect(bb.fx).toBeGreaterThan(a.fx + a.fw)
    expect(bb.fx + bb.fw).toBeLessThanOrEqual(0.9 + 1e-6)
    expect(c.fy).toBeGreaterThanOrEqual(0.7 - 1e-6)
  })

  it('builds a grid, fitting boxes to cells', () => {
    const boxes = [b('a', 0, 0), b('b', 0.3, 0), b('c', 0, 0.3), b('d', 0.3, 0.3)]
    const p = planArrange(boxes, { op: 'grid', ids: ['a', 'b', 'c', 'd'], cols: 2, region: { x: 0, y: 0, w: 1, h: 1 }, gap: 0 })
    expect(at(p, 'd')).toMatchObject({ fx: 0.5, fy: 0.5, fw: 0.5, fh: 0.5 })
  })

  it('swaps two boxes and refuses other counts', () => {
    const boxes = [b('a', 0.1, 0.1), b('b', 0.6, 0.6, 0.3, 0.3)]
    const p = planArrange(boxes, { op: 'swap', ids: ['a', 'b'] })
    expect(at(p, 'a')).toMatchObject({ fx: 0.6, fw: 0.3 })
    expect(at(p, 'b')).toMatchObject({ fx: 0.1, fw: 0.2 })
    expect(planArrange(boxes, { op: 'swap', ids: ['a'] }).warnings[0]).toMatch(/exactly two/)
  })

  it('scales around the centre and shifts, accepting percents', () => {
    const boxes = [b('a', 0.4, 0.4, 0.2, 0.2)]
    const big = at(planArrange(boxes, { op: 'scale', ids: ['a'], factor: 2 }), 'a')
    expect(big.fx).toBeCloseTo(0.3)
    expect(big.fw).toBeCloseTo(0.4)
    const s = at(planArrange(boxes, { op: 'shift', ids: ['a'], dx: -10, dy: 5 }), 'a')
    expect(s.fx).toBeCloseTo(0.3)
    expect(s.fy).toBeCloseTo(0.45)
  })

  it('keeps boxes on the canvas and above the minimum size', () => {
    const p = planArrange([b('a', 0.5, 0.5)], { op: 'set', items: [{ id: 'a', x: 0.95, y: 0.95, w: 0.001, h: 5 }] })
    const m = at(p, 'a')
    expect(m.fw).toBeGreaterThanOrEqual(0.04)
    expect(m.fx + m.fw).toBeLessThanOrEqual(1 + 1e-9)
    expect(m.fy + m.fh).toBeLessThanOrEqual(1 + 1e-9)
  })

  it('never touches locked boxes and says so', () => {
    const boxes = [b('a', 0.1, 0.1, 0.2, 0.2, 'element', true), b('b', 0.5, 0.5)]
    const p = planArrange(boxes, { op: 'align', ids: ['a', 'b'], edge: 'left' })
    expect(p.moves.map((m) => m.id)).toEqual(['b'])
    expect(p.warnings.join()).toMatch(/locked/)
    expect(planArrange(boxes, { op: 'set', items: [{ id: 'a', x: 0.9 }] }).moves).toHaveLength(0)
  })

  it('selects by kind and warns on unknown ids', () => {
    const boxes = [b('w1', 0.1, 0.1, 0.2, 0.2, 'widget'), b('n1', 0.5, 0.5), b('n2', 0.6, 0.1)]
    const p = planArrange(boxes, { op: 'align', ids: ['elements', 'ghost'], edge: 'top' })
    expect(p.moves.map((m) => m.id)).toEqual(['n1'])
    expect(p.warnings.join()).toMatch(/ghost/)
  })

  it('warns when a widget lands on another widget (elements may overlap freely)', () => {
    const boxes = [b('w1', 0, 0, 0.5, 0.5, 'widget'), b('w2', 0.5, 0, 0.5, 0.5, 'widget'), b('n', 0.5, 0.5)]
    expect(planArrange(boxes, { op: 'set', items: [{ id: 'w2', x: 0.2 }] }).warnings.join()).toMatch(/overlap/)
    expect(planArrange(boxes, { op: 'set', items: [{ id: 'n', x: 0.1, y: 0.1 }] }).warnings.join()).not.toMatch(/overlap/)
  })

  it('reports nothing moved when already in place', () => {
    const p = planArrange([b('a', 0.1, 0.1)], { op: 'shift', ids: ['a'], dx: 0.00001 })
    expect(p.moves).toHaveLength(0)
    expect(p.summary).toMatch(/already/)
  })
})

describe('screenBoxes / applyMoves', () => {
  const screen = () => ({
    widgets: [
      { id: 'w', fx: 0, fy: 0, fw: 0.5, fh: 0.5 },
      { id: 'inGroup', fx: 0, fy: 0, fw: 0.5, fh: 0.5, groupId: 'g' },
      { id: 'win', fx: 0, fy: 0, fw: 0.5, fh: 0.5, floating: true },
      { id: 'hid', fx: 0, fy: 0, fw: 0.5, fh: 0.5, hidden: true }
    ],
    groups: [{ id: 'g', fx: 0.5, fy: 0, fw: 0.5, fh: 0.5 }],
    boardElements: [{ id: 'n', fx: 0.1, fy: 0.6, fw: 0.2, fh: 0.2 }, { id: 'lk', fx: 0.4, fy: 0.6, fw: 0.2, fh: 0.2, locked: true }]
  })

  it('exposes only free, visible boxes', () => {
    expect(screenBoxes(screen()).map((x) => x.id)).toEqual(['w', 'g', 'n', 'lk'])
  })

  it('writes moves by kind and skips locked targets', () => {
    const s = screen()
    const written = applyMoves(s, [
      { id: 'n', kind: 'element', fx: 0.2, fy: 0.2, fw: 0.3, fh: 0.3 },
      { id: 'lk', kind: 'element', fx: 0, fy: 0, fw: 0.3, fh: 0.3 },
      { id: 'g', kind: 'group', fx: 0.6, fy: 0.1, fw: 0.3, fh: 0.3 }
    ])
    expect(written).toEqual(['n', 'g'])
    expect(s.boardElements[0]).toMatchObject({ fx: 0.2, fw: 0.3 })
    expect(s.boardElements[1]).toMatchObject({ fx: 0.4 })
    expect(s.groups[0]).toMatchObject({ fx: 0.6 })
  })
})

describe('arrange_canvas tool + app_state', () => {
  it('is a server tool the app executor owns', () => {
    expect(isAppTool('arrange_canvas')).toBe(true)
    expect(APP_TOOL_PLACE.arrange_canvas).toBe('server')
  })

  it('plans from live boxes and applies once', async () => {
    const arrange = vi.fn((plan: { moves: unknown[] }) => plan.moves.length)
    const deps = { canvas: { boxes: () => [b('a', 0.1, 0.1), b('b', 0.5, 0.5)], arrange } } as never
    const res = await makeAppToolExecutor(deps)('arrange_canvas', { op: 'align', ids: ['a', 'b'], edge: 'left' })
    expect(arrange).toHaveBeenCalledTimes(1)
    expect(res?.content).toMatch(/Moved 1 box/)
    const noop = await makeAppToolExecutor(deps)('arrange_canvas', { op: 'bogus' })
    expect(noop?.isError).toBe(true)
    expect(arrange).toHaveBeenCalledTimes(1)
  })

  it('refuses a locked screen', async () => {
    const deps = { canvas: { boxes: () => [b('a', 0.1, 0.1), b('b', 0.5, 0.5)], arrange: () => null } } as never
    await expect(makeAppToolExecutor(deps)('arrange_canvas', { op: 'align', ids: ['a', 'b'], edge: 'left' })).rejects.toThrow(/locked/)
  })

  it('names coarse places and lists board elements in the state block', () => {
    expect(coarsePlace(0.1, 0.1)).toBe('top-left')
    expect(coarsePlace(0.5, 0.5)).toBe('centre')
    expect(coarsePlace(0.9, 0.5)).toBe('right')
    expect(coarsePlace(0.5, 0.9)).toBe('bottom')
    const text = formatAppState({
      tree: { activeWorkspaceId: 'w', activeScreenId: 's', workspaces: [{ id: 'w', name: 'W', screens: [{ id: 's', name: 'S', widgets: [{ id: 'x', title: 'Chart', at: 'top-left' }] }] }] },
      panels: [],
      board: [{ id: 'n1', kind: 'note', text: 'Buy milk', at: 'right' }]
    })
    expect(text).toContain('Chart [x top-left]')
    expect(text).toContain('note "Buy milk" [n1 right]')
  })
})


describe('arranging "all"', () => {
  it('means the widgets and groups — a board moves only by name or "elements"', () => {
    const boxes = screenBoxes({
      widgets: [{ id: 'w1', fx: 0, fy: 0, fw: 0.3, fh: 0.3 }, { id: 'w2', fx: 0.5, fy: 0.5, fw: 0.3, fh: 0.3 }],
      boardElements: [
        { id: 'n', fx: 0.1, fy: 0.6, fw: 0.1, fh: 0.1 },
        { id: 'c', fx: 0, fy: 0, fw: 0.2, fh: 0.2, from: { id: 'n' }, to: { id: 'w1' } }
      ]
    })
    // A bound connector isn't a box to arrange at all.
    expect(boxes.map((b) => b.id)).toEqual(['w1', 'w2', 'n'])
    const all = planArrange(boxes, { op: 'grid', ids: ['all'] })
    expect(all.moves.map((m) => m.id).sort()).toEqual(['w1', 'w2'])
    const els = planArrange(boxes, { op: 'shift', ids: ['elements'], dx: 0.1 })
    expect(els.moves.map((m) => m.id)).toEqual(['n'])
  })
})
