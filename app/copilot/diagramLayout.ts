// Pure layered layout for `canvas_elements op:"diagram"`: the model sends nodes and
// edges, this decides where they go. No DOM, no stores — geometry in canvas fractions
// (0..1), same convention as widgets and board elements.

export interface DiagramNode {
  ref: string
  label: string
  shape?: 'rect' | 'ellipse' | 'note'
  color?: string
}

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
export const MAX_DIAGRAM_NODES = 30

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

/** Place the nodes in layers flowing `down` (top to bottom) or `right`. */
export function layoutDiagram(
  nodes: Array<Pick<DiagramNode, 'ref'>>,
  edges: Array<{ from: string, to: string }>,
  opts: { direction?: 'down' | 'right', region?: Region } = {}
): { placed: PlacedNode[], warnings: string[] } {
  const warnings: string[] = []
  const region = opts.region ?? DEFAULT_REGION
  const down = (opts.direction ?? 'down') === 'down'
  const refs: string[] = []
  for (const n of nodes) {
    if (refs.includes(n.ref)) warnings.push(`Duplicate node ref "${n.ref}" ignored.`)
    else refs.push(n.ref)
  }
  if (!refs.length) return { placed: [], warnings }

  const layers = assignLayers(refs, edges)
  const byLayer: string[][] = []
  for (const r of refs) (byLayer[layers.get(r)!] ??= []).push(r)
  const rows = byLayer.filter((l) => l?.length)
  const depth = rows.length
  const breadth = Math.max(...rows.map((l) => l.length))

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
  return { placed, warnings }
}
