// @vitest-environment node
import { describe, it, expect, vi } from 'vitest'
import { connectGeometry, describeElements, planElementOps, widenForLabel } from '~/copilot/canvasElements'
import { assignLayers, layoutDiagram } from '~/copilot/diagramLayout'
import { makeAppToolExecutor } from '~/copilot/copilotAppTools'
import { isNonIdempotent, APP_TOOL_PLACE } from '~/copilot/appActions'
import type { BoardElement } from '~/utils/dashboard/boardElement'

const el = (over: Partial<BoardElement> = {}): BoardElement => ({ id: 'e1', kind: 'rect', fx: 0.1, fy: 0.1, fw: 0.2, fh: 0.2, ...over })

describe('planElementOps', () => {
  it('adds with defaults, keeps geometry reachable and cascades unplaced elements', () => {
    const plan = planElementOps([
      { op: 'add', kind: 'note', content: 'hi', color: '#bbf7d0' },
      { op: 'add', kind: 'note', content: 'again' },
      { op: 'add', kind: 'rect', x: 5, y: -2, w: 9, h: 0 },
      { op: 'add', kind: 'rect', x: 1e9, y: 0, w: 1e9, h: 1 }
    ], [])
    expect(plan.adds).toHaveLength(4)
    const [a, b, c, d] = plan.adds.map((x) => x.element)
    expect(a!.color).toBe('#bbf7d0')
    expect(b!.fx).toBeGreaterThan(a!.fx)
    // Past one viewport is legal now (the canvas scrolls to it); negative space is not.
    expect(c!.fx).toBe(5)
    expect(c!.fw).toBe(9)
    expect(c!.fy).toBe(0)
    expect(c!.fh).toBeGreaterThan(0)
    // A runaway number still lands somewhere reachable.
    expect(d!.fx).toBeLessThanOrEqual(50)
    expect(d!.fw).toBeLessThanOrEqual(20)
  })

  it('drops bad colors, non-https src and media on non-notes, with warnings', () => {
    const plan = planElementOps([
      { op: 'add', kind: 'rect', color: 'red', src: 'http://x/y.png', media: { kind: 'image', src: 'https://x/y.png' } },
      { op: 'add', kind: 'note', media: { kind: 'image', src: 'https://cdn.example/a.png' } },
      { op: 'add', kind: 'note', media: { kind: 'image', src: 'javascript:alert(1)' } }
    ], [])
    expect(plan.adds[0]!.element.src).toBe('')
    expect(plan.adds[0]!.element.media).toBeUndefined()
    expect(plan.adds[1]!.element.media).toEqual({ kind: 'image', src: 'https://cdn.example/a.png' })
    expect(plan.adds[2]!.element.media).toBeUndefined()
    expect(plan.warnings.length).toBeGreaterThanOrEqual(4)
  })

  it('rejects unknown kinds and ids without failing the batch', () => {
    const plan = planElementOps([
      { op: 'add', kind: 'hexagon' },
      { op: 'update', id: 'nope', content: 'x' },
      { op: 'remove', id: 'nope' },
      { op: 'add', kind: 'text', content: 'ok' }
    ], [el()])
    expect(plan.adds).toHaveLength(1)
    expect(plan.warnings).toHaveLength(3)
  })

  it('updates geometry from the current rect and removes by id', () => {
    const plan = planElementOps([
      { op: 'update', id: 'e1', x: 0.5, content: 'moved' },
      { op: 'remove', id: 'e2' }
    ], [el(), el({ id: 'e2' })])
    expect(plan.updates[0]!.patch).toMatchObject({ fx: 0.5, fy: 0.1, fw: 0.2, fh: 0.2, content: 'moved' })
    expect(plan.removes).toEqual(['e2'])
  })

  it('connects refs added earlier, with the arrowhead on the target', () => {
    const plan = planElementOps([
      { op: 'add', kind: 'rect', ref: 'a', x: 0.1, y: 0.4, w: 0.2, h: 0.2 },
      { op: 'add', kind: 'rect', ref: 'b', x: 0.6, y: 0.4, w: 0.2, h: 0.2 },
      { op: 'connect', from: 'a', to: 'b' },
      { op: 'connect', from: 'b', to: 'a' }
    ], [])
    const [fwd, back] = plan.adds.slice(2).map((x) => x.element)
    expect(fwd).toMatchObject({ kind: 'arrow', dir: 'h' })
    expect(fwd!.reverse).toBeFalsy()
    expect(back).toMatchObject({ kind: 'arrow', dir: 'h', reverse: true })
  })

  it('connectGeometry picks diagonals and reverses so the head lands on b', () => {
    const a = { fx: 0.1, fy: 0.1, fw: 0.1, fh: 0.1 }
    const below = { fx: 0.4, fy: 0.6, fw: 0.1, fh: 0.1 }
    expect(connectGeometry(a, below).dir).toBe('dd')
    const straightDown = { fx: 0.1, fy: 0.6, fw: 0.1, fh: 0.1 }
    expect(connectGeometry(a, straightDown)).toMatchObject({ dir: 'v', reverse: false })
    expect(connectGeometry(straightDown, a)).toMatchObject({ dir: 'v', reverse: true })
    // b is up and to the right: du runs bottom-left → top-right, natural direction.
    const upRight = { fx: 0.6, fy: 0.0, fw: 0.1, fh: 0.1 }
    const lowLeft = { fx: 0.1, fy: 0.6, fw: 0.1, fh: 0.1 }
    expect(connectGeometry(lowLeft, upRight)).toMatchObject({ dir: 'du', reverse: false })
    expect(connectGeometry(upRight, lowLeft)).toMatchObject({ dir: 'du', reverse: true })
  })

  it('lays out a diagram: nodes in layers, one arrow per edge, labels on arrows', () => {
    const plan = planElementOps([{
      op: 'diagram',
      nodes: [{ ref: 'a', label: 'Start' }, { ref: 'b', label: 'Work', shape: 'ellipse' }, { ref: 'c', label: 'End' }],
      edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c', label: 'done' }]
    }], [])
    const nodes = plan.adds.filter((x) => x.ref)
    const arrows = plan.adds.filter((x) => x.element.kind === 'arrow')
    expect(nodes).toHaveLength(3)
    expect(arrows).toHaveLength(2)
    expect(arrows[1]!.element.content).toBe('done')
    const [a, b, c] = nodes.map((n) => n.element)
    expect(a!.fy).toBeLessThan(b!.fy)
    expect(b!.fy).toBeLessThan(c!.fy)
    expect(b!.kind).toBe('ellipse')
    for (const { element: e } of plan.adds) {
      expect(e.fx).toBeGreaterThanOrEqual(0)
      expect(e.fx + e.fw).toBeLessThanOrEqual(1.0001)
      expect(e.fy + e.fh).toBeLessThanOrEqual(1.0001)
    }
  })

  it('caps a batch at 60 ops', () => {
    const ops = Array.from({ length: 70 }, () => ({ op: 'add', kind: 'text' }))
    const plan = planElementOps(ops, [])
    expect(plan.adds).toHaveLength(60)
    expect(plan.warnings.join()).toMatch(/first 60/)
  })
})

describe('connector labels', () => {
  it('widens a narrow (vertical) connector so its label does not wrap per letter, keeping it centred and reachable', () => {
    const r = widenForLabel({ fx: 0.5, fy: 0.2, fw: 0.02, fh: 0.2 }, 'ok')
    expect(r.fw).toBeGreaterThanOrEqual(0.08)
    expect(r.fx + r.fw / 2).toBeCloseTo(0.51)
    // Near the right edge it stays centred on its line (the canvas grows past 1)…
    const edge = widenForLabel({ fx: 0.99, fy: 0, fw: 0.01, fh: 0.2 }, 'ok')
    expect(edge.fx + edge.fw / 2).toBeCloseTo(0.995)
    // …and near the left edge it is floored at the origin.
    expect(widenForLabel({ fx: 0, fy: 0, fw: 0.01, fh: 0.2 }, 'ok').fx).toBe(0)
    expect(widenForLabel({ fx: 0.1, fy: 0, fw: 0.5, fh: 0.2 }, 'long enough already')).toMatchObject({ fw: 0.5 })
    expect(widenForLabel({ fx: 0.1, fy: 0, fw: 0.02, fh: 0.2 }, undefined).fw).toBe(0.02)
  })

  it('applies to diagram edges and connect ops', () => {
    const plan = planElementOps([{ op: 'diagram', nodes: [{ ref: 'a', label: 'A' }, { ref: 'b', label: 'B' }], edges: [{ from: 'a', to: 'b', label: 'ok' }] }], [])
    const arrow = plan.adds.find((x) => x.element.kind === 'arrow')!.element
    expect(arrow.fw).toBeGreaterThanOrEqual(0.08)
  })
})

describe('diagramLayout', () => {
  it('survives cycles and unknown edge targets', () => {
    const layers = assignLayers(['a', 'b', 'c'], [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'c', to: 'a' }, { from: 'a', to: 'zzz' }])
    expect([...layers.values()].every((n) => n < 3)).toBe(true)
  })

  it('flows right when asked and keeps siblings side by side', () => {
    const { placed } = layoutDiagram(
      [{ ref: 'a' }, { ref: 'b' }, { ref: 'c' }],
      [{ from: 'a', to: 'b' }, { from: 'a', to: 'c' }],
      { direction: 'right' }
    )
    const by = Object.fromEntries(placed.map((p) => [p.ref, p]))
    expect(by.b!.fx).toBeGreaterThan(by.a!.fx)
    expect(by.b!.fy).not.toBeCloseTo(by.c!.fy, 3)
  })
})

describe('describeElements', () => {
  it('lists ids, geometry, text and media', () => {
    const text = describeElements([el({ kind: 'note', content: 'Buy milk', media: { kind: 'image', src: 'https://x/y.png' } })])
    expect(text).toContain('e1 note')
    expect(text).toContain('"Buy milk"')
    expect(text).toContain('+image')
  })
})

describe('canvas_elements tool', () => {
  const deps = (over: Record<string, unknown> = {}) => ({
    elements: {
      list: vi.fn(() => [el()]),
      canvas: () => ({ w: 1000, h: 500 }),
      apply: vi.fn((plan: { adds: unknown[], updates: unknown[], removes: unknown[] }) => ({ ids: plan.adds.map((_, i) => `n${i}`), updated: plan.updates.length, removed: plan.removes.length })),
      ...over
    }
  }) as never

  it('lists without applying anything', async () => {
    const d = deps()
    const res = await makeAppToolExecutor(d)('canvas_elements', { ops: [{ op: 'list' }] })
    expect(res?.content).toContain('e1 rect')
    expect((d as { elements: { apply: ReturnType<typeof vi.fn> } }).elements.apply).not.toHaveBeenCalled()
  })

  it('applies a batch in one call and reports ref ids and warnings', async () => {
    const d = deps()
    const res = await makeAppToolExecutor(d)('canvas_elements', {
      ops: [{ op: 'add', kind: 'note', ref: 'n', content: 'x' }, { op: 'add', kind: 'rect', color: 'nope' }]
    })
    expect((d as { elements: { apply: ReturnType<typeof vi.fn> } }).elements.apply).toHaveBeenCalledTimes(1)
    expect(res?.content).toContain('added 2')
    expect(res?.content).toContain('n=n0')
    expect(res?.content).toContain('Warning')
  })

  it('refuses a locked screen', async () => {
    const d = deps({ apply: vi.fn(() => null) })
    await expect(makeAppToolExecutor(d)('canvas_elements', { ops: [{ op: 'add', kind: 'note' }] })).rejects.toThrow(/locked/)
  })

  it('is a browser tool and non-idempotent only when it draws', () => {
    expect(APP_TOOL_PLACE.canvas_elements).toBe('browser')
    expect(isNonIdempotent('canvas_elements', { ops: [{ op: 'add' }] })).toBe(true)
    expect(isNonIdempotent('canvas_elements', { ops: [{ op: 'list' }] })).toBe(false)
  })
})
