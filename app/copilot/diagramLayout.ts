// Pure layouts for `canvas_elements op:"diagram"`: the model sends nodes and edges,
// this decides where they go — layered (flowcharts, trees, org charts), radial (mind
// maps) or a grid. No DOM, no stores — geometry in canvas fractions, same convention as
// widgets and board elements (1 = one viewport; a big diagram may run past it, the
// board scrolls and zooms).

export interface DiagramNode {
  ref: string
  label: string
  /** Any closed shape, a sticky note or plain text. */
  shape?: string
  color?: string
}

export type DiagramLayout = 'flow' | 'tree' | 'radial' | 'grid'
export const DIAGRAM_LAYOUTS: readonly DiagramLayout[] = ['flow', 'tree', 'radial', 'grid']

export interface DiagramEdge {
  from: string
  to: string
  label?: string
}

export interface Region {
  x: number
  y: number
  w: number
  h: number
}

export interface PlacedNode {
  ref: string
  fx: number
  fy: number
  fw: number
  fh: number
}

export const DEFAULT_REGION: Region = { x: 0.05, y: 0.08, w: 0.9, h: 0.84 }
export const MAX_DIAGRAM_NODES = 80

/**
 * Layer = longest path from any source. Cycles can't make a longest path, so the
 * relaxation is capped at `n` passes: a back edge simply stops pushing its target
 * deeper (the layout stays readable, the arrow just points "up").
 */
export function assignLayers(refs: string[], edges: Array<{ from: string, to: string }>): Map<string, number> {
  const layer = new Map(refs.map((r) => [r, 0]))
  const known = new Set(refs)
  const live = edges.filter((e) => known.has(e.from) && known.has(e.to) && e.from !== e.to)
  for (let pass = 0; pass < refs.length; pass++) {
    let changed = false
    for (const e of live) {
      const next = layer.get(e.from)! + 1
      if (next > layer.get(e.to)! && next < refs.length) {
        layer.set(e.to, next)
        changed = true
      }
    }
    if (!changed) break
  }
  return layer
}

/**
 * The region a diagram gets when the model names none: the default one, grown so a big
 * diagram keeps readable nodes instead of shrinking them into the first screen.
 */
export function regionFor(layout: DiagramLayout, depth: number, breadth: number, count: number, down: boolean, origin = { x: DEFAULT_REGION.x, y: DEFAULT_REGION.y }): Region {
  let w: number, h: number
  if (layout === 'grid') {
    const cols = Math.ceil(Math.sqrt(count))
    w = cols * 0.2
    h = Math.ceil(count / cols) * 0.24
  } else if (layout === 'radial') {
    w = h = 0.35 + depth * 0.3
  } else if (down) {
    w = breadth * 0.24
    h = depth * 0.2
  } else {
    w = depth * 0.26
    h = breadth * 0.2
  }
  return { x: origin.x, y: origin.y, w: Math.max(DEFAULT_REGION.w, w), h: Math.max(DEFAULT_REGION.h, h) }
}

/** Place the nodes: in layers flowing `down` or `right` (flow / tree), in rings round
 *  the first source (radial), or row by row (grid). */
export function layoutDiagram(
  nodes: Array<Pick<DiagramNode, 'ref'>>,
  edges: Array<{ from: string, to: string }>,
  opts: { direction?: 'down' | 'right', region?: Region, layout?: DiagramLayout, origin?: { x: number, y: number } } = {}
): { placed: PlacedNode[], warnings: string[], region: Region } {
  const warnings: string[] = []
  const layout = opts.layout ?? 'flow'
  const down = (opts.direction ?? 'down') === 'down'
  const refs: string[] = []
  for (const n of nodes) {
    if (refs.includes(n.ref)) warnings.push(`Duplicate node ref "${n.ref}" ignored.`)
    else refs.push(n.ref)
  }
  if (!refs.length) return { placed: [], warnings, region: opts.region ?? DEFAULT_REGION }

  const layers = assignLayers(refs, edges)
  const byLayer: string[][] = []
  for (const r of refs) (byLayer[layers.get(r)!] ??= []).push(r)
  const rows = byLayer.filter((l) => l?.length)
  const depth = rows.length
  const breadth = Math.max(...rows.map((l) => l.length))
  const region = opts.region ?? regionFor(layout, depth, breadth, refs.length, down, opts.origin)

  if (layout === 'grid') return { placed: gridLayout(refs, region), warnings, region }
  if (layout === 'radial') return { placed: radialLayout(rows, edges, region), warnings, region }
  untangle(rows, edges)

  // The layer axis and the cross axis, then back to x/y.
  const layerSpan = (down ? region.h : region.w) / depth
  const crossSpan = (down ? region.w : region.h) / breadth
  const nodeLayer = Math.min(layerSpan * 0.55, down ? 0.14 : 0.22)
  const nodeCross = Math.min(crossSpan * 0.72, down ? 0.22 : 0.14)

  const placed: PlacedNode[] = []
  rows.forEach((row, li) => {
    const rowCross = (down ? region.w : region.h) / 2
    const start = rowCross - (row.length * crossSpan) / 2
    row.forEach((ref, ci) => {
      const layerCentre = (down ? region.y : region.x) + layerSpan * (li + 0.5)
      const crossCentre = (down ? region.x : region.y) + start + crossSpan * (ci + 0.5)
      const fw = down ? nodeCross : nodeLayer
      const fh = down ? nodeLayer : nodeCross
      const cx = down ? crossCentre : layerCentre
      const cy = down ? layerCentre : crossCentre
      placed.push({ ref, fx: cx - fw / 2, fy: cy - fh / 2, fw, fh })
    })
  })
  return { placed, warnings, region }
}

/**
 * Order each layer so edges cross less: a few sweeps that sort a layer by the mean
 * position of its neighbours (the barycentre heuristic), down then up. Nodes with no
 * neighbours keep their place. In place.
 */
export function untangle(rows: string[][], edges: Array<{ from: string, to: string }>, sweeps = 4) {
  // A node's cross position: rows are centred, one slot per node, so slot i of a row of
  // n sits at i − (n − 1)/2.
  const pos = new Map<string, number>()
  const place = (row: string[]) => row.forEach((ref, i) => pos.set(ref, i - (row.length - 1) / 2))
  rows.forEach(place)
  const nbrs = new Map<string, string[]>()
  for (const e of edges) {
    if (!pos.has(e.from) || !pos.has(e.to) || e.from === e.to) continue
    ;(nbrs.get(e.from) ?? nbrs.set(e.from, []).get(e.from)!).push(e.to)
    ;(nbrs.get(e.to) ?? nbrs.set(e.to, []).get(e.to)!).push(e.from)
  }
  const sortRow = (row: string[]) => {
    const bary = new Map(row.map((ref, i) => {
      const ns = nbrs.get(ref) ?? []
      return [ref, ns.length ? ns.reduce((s, n) => s + pos.get(n)!, 0) / ns.length : pos.get(ref)!] as const
    }))
    row.sort((a, b) => bary.get(a)! - bary.get(b)!)
    place(row)
  }
  for (let s = 0; s < sweeps; s++) {
    for (let i = 1; i < rows.length; i++) sortRow(rows[i]!)
    for (let i = rows.length - 2; i >= 0; i--) sortRow(rows[i]!)
  }
}

function gridLayout(refs: string[], region: Region): PlacedNode[] {
  const cols = Math.ceil(Math.sqrt(refs.length))
  const rowsN = Math.ceil(refs.length / cols)
  const cw = region.w / cols
  const ch = region.h / rowsN
  const fw = Math.min(cw * 0.82, 0.2)
  const fh = Math.min(ch * 0.7, 0.18)
  return refs.map((ref, i) => {
    const cx = region.x + cw * ((i % cols) + 0.5)
    const cy = region.y + ch * (Math.floor(i / cols) + 0.5)
    return { ref, fx: cx - fw / 2, fy: cy - fh / 2, fw, fh }
  })
}

/**
 * Rings round the root (the first layer's first node): layer n sits on ring n, and each
 * node takes the angle slice of its parent's, so a branch stays together.
 */
function radialLayout(rows: string[][], edges: Array<{ from: string, to: string }>, region: Region): PlacedNode[] {
  const cx = region.x + region.w / 2
  const cy = region.y + region.h / 2
  const rings = rows.length
  const ringX = rings > 1 ? (region.w / 2) * 0.82 / (rings - 1) : 0
  const ringY = rings > 1 ? (region.h / 2) * 0.82 / (rings - 1) : 0
  const fw = Math.min(0.18, Math.max(0.1, ringX * 0.7 || 0.18))
  const fh = Math.min(0.12, Math.max(0.07, ringY * 0.45 || 0.12))
  const parent = new Map<string, string>()
  for (const e of edges) if (!parent.has(e.to)) parent.set(e.to, e.from)
  // Angle slice per node: [start, end) in radians.
  const slice = new Map<string, [number, number]>()
  const placed: PlacedNode[] = []
  const put = (ref: string, x: number, y: number) => placed.push({ ref, fx: x - fw / 2, fy: y - fh / 2, fw, fh })
  // The root(s) share the centre's full turn.
  const roots = rows[0] ?? []
  roots.forEach((ref, i) => {
    const span = (Math.PI * 2) / roots.length
    slice.set(ref, [i * span, (i + 1) * span])
    if (i === 0) put(ref, cx, cy)
    else put(ref, cx + Math.cos(i * span) * ringX * 0.5, cy + Math.sin(i * span) * ringY * 0.5)
  })
  for (let li = 1; li < rings; li++) {
    // Group this ring's nodes under their parents, in the parents' angular order.
    const groups = new Map<string, string[]>()
    for (const ref of rows[li]!) {
      const p = parent.get(ref) ?? roots[0]!
      ;(groups.get(p) ?? groups.set(p, []).get(p)!).push(ref)
    }
    for (const [p, kids] of groups) {
      const [a0, a1] = slice.get(p) ?? [0, Math.PI * 2]
      const step = (a1 - a0) / kids.length
      kids.forEach((ref, k) => {
        const s0 = a0 + step * k
        slice.set(ref, [s0, s0 + step])
        const a = s0 + step / 2 - Math.PI / 2
        put(ref, cx + Math.cos(a) * ringX * li, cy + Math.sin(a) * ringY * li)
      })
    }
  }
  return placed
}
