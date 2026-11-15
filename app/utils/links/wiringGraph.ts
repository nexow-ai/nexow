// Geometry for the Wires-tab map. The old picture was a single star — every
// neighbour sat on one ring and every line ran to the centre — so two widgets
// that were also wired to each other, or a widget with a dozen sources, looked
// the same as a lone spoke. This lays nodes on concentric rings (widgets
// inside, sources outside) and draws EVERY declared edge, including chords
// between neighbours, in the same 0–100 space the SVG viewBox and the HTML
// overlay already share.
import { harnessPositions, RADIAL_CENTER } from '~/utils/links/radial'
import type { LinksRadialKind } from '~/components/links/radialTypes'

export const WIRING_CENTER_ID = '__center'

export interface WiringGraphEdge {
  from: string
  to: string
  bidirectional?: boolean
}

export interface LaidOutNode {
  id: string
  kind: LinksRadialKind
  x: number
  y: number
  ring: number
  index: number
}

export interface LaidOutEdge {
  id: string
  from: string
  to: string
  x1: number
  y1: number
  x2: number
  y2: number
  /** Midpoint pulled off the straight line so a neighbour-to-neighbour chord
   *  does not run through the centre hub. */
  cx: number
  cy: number
  bidirectional?: boolean
}

const RING_CAP = 10
const RING_GAP = 13
const INNER_RADIUS = 26
const SINGLE_RADIUS = 36

function ringRadii(ringCount: number): number[] {
  if (ringCount <= 1) return [SINGLE_RADIUS]
  return Array.from({ length: ringCount }, (_, i) => INNER_RADIUS + i * RING_GAP)
}

/** Split a long list into rings of RING_CAP so a busy widget does not pile
 *  twenty logos on top of each other. */
function chunk<T>(items: T[], size: number): T[][] {
  if (!items.length) return []
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

/**
 * Pack nodes onto rings: widgets first (closer to the hub), then connections,
 * then backends (and the legacy bots & agents). A lone short list stays on one ring so a simple wiring
 * still reads as the familiar star.
 */
export function packWiringRings(nodes: { id: string, kind: LinksRadialKind }[]): { id: string, kind: LinksRadialKind }[][] {
  if (nodes.length === 0) return []
  if (nodes.length <= 8) return [nodes]

  const widgets = nodes.filter((n) => n.kind === 'widget')
  const connections = nodes.filter((n) => n.kind === 'connection')
  const others = nodes.filter((n) => n.kind === 'bot' || n.kind === 'agent' || n.kind === 'backend')

  const rings: { id: string, kind: LinksRadialKind }[][] = []
  for (const group of [widgets, connections, others]) {
    rings.push(...chunk(group, RING_CAP))
  }
  return rings.filter((r) => r.length)
}

export function layoutWiringGraph(
  nodes: { id: string, kind: LinksRadialKind }[],
  edges: WiringGraphEdge[],
  positions: Readonly<Record<string, { x: number; y: number }>> = {}
): { nodes: LaidOutNode[], edges: LaidOutEdge[] } {
  const rings = packWiringRings(nodes)
  const radii = ringRadii(rings.length)
  const placed = new Map<string, LaidOutNode>()

  placed.set(WIRING_CENTER_ID, {
    id: WIRING_CENTER_ID,
    kind: 'widget',
    x: RADIAL_CENTER,
    y: RADIAL_CENTER,
    ring: -1,
    index: 0
  })

  rings.forEach((ring, ringIndex) => {
    const pts = harnessPositions(ring.length, radii[ringIndex] ?? SINGLE_RADIUS)
    ring.forEach((n, i) => {
      const p = pts[i]!
      placed.set(n.id, {
        id: n.id,
        kind: n.kind,
        x: p.x,
        y: p.y,
        ring: ringIndex,
        index: i
      })
    })
  })

  for (const [id, point] of Object.entries(positions)) {
    const node = placed.get(id)
    if (node && id !== WIRING_CENTER_ID && Number.isFinite(point.x) && Number.isFinite(point.y)) {
      node.x = point.x; node.y = point.y
    }
  }

  const laidEdges: LaidOutEdge[] = []
  const seen = new Set<string>()
  for (const e of edges) {
    const a = placed.get(e.from)
    const b = placed.get(e.to)
    if (!a || !b) continue
    const key = [e.from, e.to].sort().join('>')
    if (seen.has(key)) continue
    seen.add(key)

    const mx = (a.x + b.x) / 2
    const my = (a.y + b.y) / 2
    const touchesHub = e.from === WIRING_CENTER_ID || e.to === WIRING_CENTER_ID
    // Pull the midpoint away from the hub so a chord between two neighbours
    // stays a rim arc instead of cutting the centre widget in half.
    let cx = mx
    let cy = my
    if (!touchesHub) {
      const vx = mx - RADIAL_CENTER
      const vy = my - RADIAL_CENTER
      const len = Math.hypot(vx, vy) || 1
      cx = mx + (vx / len) * 6
      cy = my + (vy / len) * 6
    }

    laidEdges.push({
      id: key,
      from: e.from,
      to: e.to,
      x1: a.x,
      y1: a.y,
      x2: b.x,
      y2: b.y,
      cx,
      cy,
      bidirectional: e.bidirectional
    })
  }

  return {
    nodes: [...placed.values()].filter((n) => n.id !== WIRING_CENTER_ID),
    edges: laidEdges
  }
}
