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
    // Past one viewport is legal (the canvas scrolls to it), and so is left of / above
    // the origin: the host moves the whole board back onto it (normalizeBoardOrigin).
    expect(c!.fx).toBe(5)
    expect(c!.fw).toBe(9)
    expect(c!.fy).toBe(-2)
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
      { op: 'add', kind: 'blob' },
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
    // …and near the left edge too (the board is moved back onto the origin as a whole).
    const left = widenForLabel({ fx: 0, fy: 0, fw: 0.01, fh: 0.2 }, 'ok')
    expect(left.fx + left.fw / 2).toBeCloseTo(0.005)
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

  it('is a server tool (one layout writer) and non-idempotent only when it draws', () => {
    expect(APP_TOOL_PLACE.canvas_elements).toBe('server')
    expect(isNonIdempotent('canvas_elements', { ops: [{ op: 'template' }] })).toBe(true)
    expect(isNonIdempotent('canvas_elements', { ops: [{ op: 'focus' }] })).toBe(false)
    expect(isNonIdempotent('canvas_elements', { ops: [{ op: 'add' }] })).toBe(true)
    expect(isNonIdempotent('canvas_elements', { ops: [{ op: 'list' }] })).toBe(false)
  })
})

describe('planElementOps — the agentic board', () => {
  it('connect stores a binding (refs resolved later) plus a legacy box', () => {
    const plan = planElementOps([
      { op: 'add', kind: 'rect', ref: 'a', x: 0.1, y: 0.4, w: 0.2, h: 0.2 },
      { op: 'connect', from: 'a', to: 'w1', route: 'elbow', toSide: 'l', content: 'feeds' }
    ], [], { w: 1000, h: 500 }, [{ id: 'w1', fx: 0.6, fy: 0.4, fw: 0.2, fh: 0.2 }])
    const arrow = plan.adds[1]!.element
    expect(arrow.from).toEqual({ id: 'ref:a' })
    expect(arrow.to).toEqual({ id: 'w1', side: 'l' })
    expect(arrow.route).toBe('elbow')
    expect(arrow.dir).toBe('h')
    expect(arrow.fx).toBeLessThan(0.31)
    expect(arrow.fx + arrow.fw).toBeGreaterThan(0.59)
  })

  it('refuses a connect to nothing', () => {
    const plan = planElementOps([{ op: 'connect', from: 'ghost', to: 'nope' }], [])
    expect(plan.adds).toHaveLength(0)
    expect(plan.warnings.join()).toMatch(/connect: unknown/)
  })

  it('validates link URLs and keeps long docs', () => {
    const doc = '# Notes\n' + 'x'.repeat(5000)
    const plan = planElementOps([
      { op: 'add', kind: 'link', src: 'http://example.com', content: 'Example' },
      { op: 'add', kind: 'link', src: 'javascript:alert(1)' },
      { op: 'add', kind: 'doc', content: doc }
    ], [])
    expect(plan.adds[0]!.element.src).toBe('http://example.com')
    expect(plan.adds[1]!.element.src).toBe('')
    expect(plan.adds[2]!.element.content).toBe(doc)
  })

  it('places a diagram in free space right of what is on the board', () => {
    const plan = planElementOps([{ op: 'diagram', nodes: [{ ref: 'a', label: 'A' }, { ref: 'b', label: 'B' }], edges: [{ from: 'a', to: 'b' }] }],
      [el({ fx: 0.1, fw: 0.8 })])
    const nodes = plan.adds.filter((a) => a.ref)
    for (const n of nodes) expect(n.element.fx).toBeGreaterThan(0.9)
    // Edges are bound to the nodes, so they follow them.
    const arrow = plan.adds.find((a) => a.element.kind === 'arrow')!.element
    expect(arrow.from).toEqual({ id: 'ref:a' })
  })

  it('lays out radial mind maps round the root and grids in rows', () => {
    const radial = layoutDiagram([{ ref: 'r' }, { ref: 'a' }, { ref: 'b' }, { ref: 'c' }], [{ from: 'r', to: 'a' }, { from: 'r', to: 'b' }, { from: 'r', to: 'c' }], { layout: 'radial' })
    const by = Object.fromEntries(radial.placed.map((p) => [p.ref, p]))
    const centre = (p: { fx: number, fy: number, fw: number, fh: number }) => ({ x: p.fx + p.fw / 2, y: p.fy + p.fh / 2 })
    const dist = (r: string) => Math.hypot(centre(by[r]!).x - centre(by.r!).x, centre(by[r]!).y - centre(by.r!).y)
    expect(dist('a')).toBeCloseTo(dist('b'), 2)
    expect(dist('a')).toBeGreaterThan(0.1)
    const grid = layoutDiagram([{ ref: 'a' }, { ref: 'b' }, { ref: 'c' }, { ref: 'd' }], [], { layout: 'grid' })
    const g = Object.fromEntries(grid.placed.map((p) => [p.ref, p]))
    expect(g.a!.fy).toBeCloseTo(g.b!.fy)
    expect(g.c!.fy).toBeGreaterThan(g.a!.fy)
  })

  it('frames a diagram when asked', () => {
    const plan = planElementOps([{ op: 'diagram', frame: 'Flow', nodes: [{ ref: 'a', label: 'A' }] }], [])
    const frame = plan.adds.find((a) => a.element.kind === 'frame')!.element
    const node = plan.adds.find((a) => a.ref === 'a')!.element
    expect(frame.content).toBe('Flow')
    expect(node.fx).toBeGreaterThan(frame.fx)
    expect(node.fy).toBeGreaterThan(frame.fy)
    expect(node.fx + node.fw).toBeLessThan(frame.fx + frame.fw)
  })

  it('records focus for this batch, named refs, or everything', () => {
    expect(planElementOps([{ op: 'add', kind: 'note', ref: 'n' }, { op: 'focus' }], []).focus).toMatchObject({ added: true })
    expect(planElementOps([{ op: 'add', kind: 'note', ref: 'n' }, { op: 'focus', ids: ['n', 'e1'] }], [el()]).focus).toMatchObject({ refs: ['n'], ids: ['e1'] })
    expect(planElementOps([{ op: 'focus', ids: ['all'] }], []).focus).toMatchObject({ all: true })
  })

  it('pages the element list', () => {
    const many = Array.from({ length: 5 }, (_, i) => el({ id: `e${i}` }))
    const text = describeElements(many, 2, 2)
    expect(text).toContain('e2 rect')
    expect(text).not.toContain('e1 rect')
    expect(text).toContain('offset:4')
  })
})

describe('board templates', () => {
  const kinds = (ops: unknown) => planElementOps(ops, []).adds.map((a) => a.element.kind)

  it('builds a kanban of frames holding notes', () => {
    const k = kinds([{ op: 'template', name: 'kanban', columns: [{ title: 'Todo', cards: ['a', 'b'] }, { title: 'Done', cards: ['c'] }] }])
    expect(k.filter((x) => x === 'frame')).toHaveLength(2)
    expect(k.filter((x) => x === 'note')).toHaveLength(3)
  })

  it('builds a mind map as a radial diagram with bound branches', () => {
    const plan = planElementOps([{ op: 'template', name: 'mindmap', title: 'Launch', items: ['Marketing', { label: 'Product', children: ['Beta', 'GA'] }] }], [])
    expect(plan.adds.filter((a) => a.element.kind === 'arrow')).toHaveLength(4)
    expect(plan.adds.every((a) => a.element.kind !== 'arrow' || (a.element.from && a.element.to))).toBe(true)
  })

  it('builds a research board: frame, doc, findings, link cards, chart, questions', () => {
    const plan = planElementOps([{
      op: 'template', name: 'research_board', title: 'EV batteries',
      summary: '## Summary\nCATL leads [1].',
      sources: [{ title: 'Report', url: 'https://example.com/r', note: 'Market share' }, { title: 'Bad', url: 'javascript:x' }],
      findings: ['CATL ~37%', 'BYD rising'],
      questions: ['Solid state timeline?'],
      chart: 'pie title Share\n"CATL": 37\n"BYD": 16'
    }], [])
    const k = plan.adds.map((a) => a.element.kind)
    expect(k[0]).toBe('frame')
    for (const want of ['doc', 'note', 'link', 'mermaid', 'checklist'] as const) expect(k).toContain(want)
    const links = plan.adds.filter((a) => a.element.kind === 'link').map((a) => a.element.src)
    expect(links).toEqual(['https://example.com/r', ''])
    // The frame holds everything else.
    const frame = plan.adds[0]!.element
    for (const { element: e } of plan.adds.slice(1)) {
      expect(e.fx).toBeGreaterThanOrEqual(frame.fx)
      expect(e.fx + e.fw).toBeLessThanOrEqual(frame.fx + frame.fw + 1e-9)
      expect(e.fy + e.fh).toBeLessThanOrEqual(frame.fy + frame.fh + 1e-9)
    }
  })

  it('builds timelines, SWOTs and 2×2s, and explains a bad template', () => {
    expect(kinds([{ op: 'template', name: 'timeline', items: [{ label: 'a', date: '2025' }, { label: 'b' }] }]).filter((x) => x === 'arrow')).toHaveLength(1)
    expect(kinds([{ op: 'template', name: 'swot', strengths: ['x'], threats: ['y'] }]).filter((x) => x === 'frame')).toHaveLength(4)
    expect(kinds([{ op: 'template', name: 'matrix2x2', quadrants: ['a', 'b', 'c', 'd'], items: [{ label: 'p', x: 0.9, y: 0.9 }] }])).toContain('note')
    const bad = planElementOps([{ op: 'template', name: 'nope' }], [])
    expect(bad.adds).toHaveLength(0)
    expect(bad.warnings.join()).toMatch(/Unknown template/)
  })

  it('builds a flowchart: terminators, decisions, branches by label, and a stop', () => {
    const plan = planElementOps([{
      op: 'template', name: 'flowchart', title: 'Orders',
      steps: ['Start', 'Receive order', { label: 'In stock?', next: [{ to: 'Ship', label: 'yes' }, { to: 'backorder', label: 'no' }] }, { label: 'Ship', next: 'End' }, { id: 'backorder', label: 'Backorder', next: [] }, 'End']
    }], [])
    expect(plan.warnings).toEqual([])
    const shape = (label: string) => plan.adds.find((a) => a.element.content === label)!.element.kind
    expect(shape('Start')).toBe('ellipse')
    expect(shape('End')).toBe('ellipse')
    expect(shape('In stock?')).toBe('diamond')
    expect(shape('Receive order')).toBe('rect')
    const arrows = plan.adds.filter((a) => a.element.kind === 'arrow').map((a) => a.element.content ?? '')
    // start→receive, receive→decision, yes, no, ship→end; nothing out of Backorder.
    expect(arrows).toHaveLength(5)
    expect(arrows).toEqual(expect.arrayContaining(['yes', 'no']))
    expect(plan.adds.some((a) => a.element.kind === 'frame' && a.element.content === 'Orders')).toBe(true)
  })

  it('builds swimlanes with each step in its lane, joined in order', () => {
    const plan = planElementOps([{ op: 'template', name: 'swimlane', lanes: ['Customer', 'Shop'], steps: [{ lane: 'Customer', label: 'Order' }, { lane: 'Shop', label: 'Pack' }, { lane: 'Nobody', label: 'x' }, { lane: 'Customer', label: 'Receive' }] }], [])
    const lanes = plan.adds.filter((a) => a.element.kind === 'frame').map((a) => a.element)
    expect(lanes.map((l) => l.content)).toEqual(['Customer', 'Shop'])
    const step = (label: string) => plan.adds.find((a) => a.element.content === label)!.element
    const inLane = (e: { fy: number, fh: number }, l: { fy: number, fh: number }) => e.fy >= l.fy && e.fy + e.fh <= l.fy + l.fh + 1e-9
    expect(inLane(step('Order'), lanes[0]!)).toBe(true)
    expect(inLane(step('Pack'), lanes[1]!)).toBe(true)
    expect(plan.adds.filter((a) => a.element.kind === 'arrow')).toHaveLength(2)
  })

  it('builds a retro, a fishbone and a customer journey', () => {
    const retro = planElementOps([{ op: 'template', name: 'retro', went_well: ['a'], to_improve: ['b', 'c'], actions: [] }], [])
    expect(retro.adds.filter((a) => a.element.kind === 'frame').map((a) => a.element.content)).toEqual(['Went well', 'To improve', 'Actions'])
    expect(retro.adds.filter((a) => a.element.kind === 'note')).toHaveLength(3)

    const fish = planElementOps([{ op: 'template', name: 'fishbone', problem: 'Churn', causes: [{ category: 'Price', items: ['too high'] }, { category: 'Support', items: [] }, { category: 'Product' }] }], [])
    expect(fish.warnings).toEqual([])
    const head = fish.adds.find((a) => a.element.content === 'Churn')!.element
    const lines = fish.adds.filter((a) => a.element.kind === 'line' || a.element.kind === 'arrow')
    // A spine into the head plus one bone per cause.
    expect(lines).toHaveLength(4)
    const spine = lines.find((a) => a.element.kind === 'arrow')!.element
    expect(spine.to).toMatchObject({ side: 'l' })
    const bones = fish.adds.filter((a) => a.element.kind === 'rect' && a.element !== head).map((a) => a.element)
    // Causes alternate above and below the spine.
    expect(bones[0]!.fy).toBeLessThan(head.fy)
    expect(bones[1]!.fy).toBeGreaterThan(head.fy + head.fh)

    const journey = planElementOps([{ op: 'template', name: 'customer_journey', stages: [{ name: 'Discover', actions: ['search'], pains: ['ads'] }, { name: 'Buy', actions: ['pay'] }] }], [])
    expect(journey.adds.filter((a) => a.element.kind === 'frame').map((a) => a.element.content)).toEqual(['Discover', 'Buy'])
    // Only the rows some stage fills.
    expect(journey.adds.filter((a) => a.element.kind === 'text').map((a) => a.element.content)).toEqual(['Actions', 'Pain points'])
    expect(journey.adds.filter((a) => a.element.kind === 'note')).toHaveLength(3)

    for (const [name, want] of [['flowchart', /steps/], ['swimlane', /lanes/], ['fishbone', /problem/], ['customer_journey', /stages/]] as const) {
      expect(planElementOps([{ op: 'template', name }], []).warnings.join()).toMatch(want)
    }
  })
})

describe('canvas_elements tool — focus', () => {
  it('frames what the batch added, by the ids it was given', async () => {
    const focus = vi.fn(() => true)
    const d = {
      elements: {
        list: () => [],
        canvas: () => ({ w: 1000, h: 500 }),
        apply: vi.fn((plan: { adds: unknown[] }) => ({ ids: plan.adds.map((_, i) => `n${i}`), updated: 0, removed: 0 })),
        focus
      }
    } as never
    const res = await makeAppToolExecutor(d)('canvas_elements', { ops: [{ op: 'add', kind: 'note', ref: 'a' }, { op: 'add', kind: 'note' }, { op: 'focus' }] })
    expect(focus).toHaveBeenCalledWith(['n0', 'n1'])
    expect(res?.content).toContain('Zoomed')
  })

  it('runs a focus-only call (what a server run asks the tab) without writing', async () => {
    const focus = vi.fn(() => true)
    const apply = vi.fn()
    const d = { elements: { list: () => [el()], canvas: () => ({ w: 1000, h: 500 }), apply, focus } } as never
    await makeAppToolExecutor(d)('canvas_elements', { ops: [{ op: 'focus', ids: ['e1'] }] })
    expect(apply).not.toHaveBeenCalled()
    expect(focus).toHaveBeenCalledWith(['e1'])
  })
})

describe('canvas_elements — present', () => {
  it('collects frames to walk through, by id and by ref, in the order given', () => {
    const frame = { id: 'f1', kind: 'frame' as const, fx: 0, fy: 0, fw: 0.5, fh: 0.5 }
    const plan = planElementOps([{ op: 'add', kind: 'frame', ref: 'b', content: 'B' }, { op: 'present', ids: ['b', 'f1', 'nope'] }], [frame])
    expect(plan.present).toEqual({ ids: ['f1'], refs: ['b'] })
    expect(plan.warnings.join()).toMatch(/nope/)
    expect(planElementOps([{ op: 'present' }], []).present).toEqual({ ids: [], refs: [] })
  })
})

describe('diagram untangling', () => {
  it('orders layers so edges stop crossing', async () => {
    const { untangle } = await import('~/copilot/diagramLayout')
    // a→y, b→x drawn in input order crosses; untangled, it doesn't.
    const rows = [['a', 'b'], ['x', 'y']]
    untangle(rows, [{ from: 'a', to: 'y' }, { from: 'b', to: 'x' }])
    const crossing = rows[0]!.indexOf('a') < rows[0]!.indexOf('b') !== rows[1]!.indexOf('y') < rows[1]!.indexOf('x')
    expect(crossing).toBe(false)
  })
})

describe('keeping boxes apart', () => {
  it('moves a new box off one it would cover, and says so', () => {
    const plan = planElementOps([
      { op: 'add', kind: 'rect', ref: 'a', x: 0.1, y: 0.1, w: 0.2, h: 0.1 },
      { op: 'add', kind: 'rect', ref: 'b', x: 0.15, y: 0.12, w: 0.2, h: 0.1 },
      { op: 'add', kind: 'text', content: 'caption', x: 0.1, y: 0.1, w: 0.2, h: 0.1 },
      { op: 'add', kind: 'note', x: 0.1, y: 0.1, w: 0.1, h: 0.1, overlap: true }
    ], [])
    const [a, b, text, note] = plan.adds.map((x) => x.element)
    const clear = b!.fx >= a!.fx + a!.fw || b!.fx + b!.fw <= a!.fx || b!.fy >= a!.fy + a!.fh || b!.fy + b!.fh <= a!.fy
    expect(clear).toBe(true)
    // Text may sit on things; overlap:true opts out.
    expect(text!.fx).toBe(0.1)
    expect(note!.fx).toBe(0.1)
    expect(plan.warnings.join()).toMatch(/Moved 1 new box/)
  })

  it('lists boxes that cover each other', async () => {
    const { overlappingElements } = await import('~/copilot/canvasElements')
    const box = (id: string, fx: number, kind = 'rect') => ({ id, kind, fx, fy: 0, fw: 0.2, fh: 0.2 }) as BoardElement
    expect(overlappingElements([box('a', 0), box('b', 0.1), box('c', 0.5), box('f', 0, 'frame')])).toEqual([['a', 'b']])
  })
})
