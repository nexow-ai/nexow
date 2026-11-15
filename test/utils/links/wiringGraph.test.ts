import { describe, expect, it } from 'vitest'
import { RADIAL_CENTER } from '~/utils/links/radial'
import {
  WIRING_CENTER_ID,
  layoutWiringGraph,
  packWiringRings
} from '~/utils/links/wiringGraph'

const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps

describe('packWiringRings', () => {
  it('keeps a short list on a single ring', () => {
    const nodes = [
      { id: 'w', kind: 'widget' as const },
      { id: 'c', kind: 'connection' as const },
      { id: 'b', kind: 'bot' as const }
    ]
    expect(packWiringRings(nodes)).toEqual([nodes])
  })

  it('splits a busy graph by kind, widgets inside', () => {
    const nodes = [
      { id: 'w1', kind: 'widget' as const },
      { id: 'w2', kind: 'widget' as const },
      { id: 'c1', kind: 'connection' as const },
      { id: 'c2', kind: 'connection' as const },
      { id: 'c3', kind: 'connection' as const },
      { id: 'c4', kind: 'connection' as const },
      { id: 'c5', kind: 'connection' as const },
      { id: 'c6', kind: 'connection' as const },
      { id: 'b1', kind: 'bot' as const }
    ]
    const rings = packWiringRings(nodes)
    expect(rings[0]!.every((n) => n.kind === 'widget')).toBe(true)
    expect(rings[1]!.every((n) => n.kind === 'connection')).toBe(true)
    expect(rings.at(-1)!.every((n) => n.kind === 'bot')).toBe(true)
  })
})

describe('layoutWiringGraph', () => {
  it('places every node and the hub spokes', () => {
    const nodes = [
      { id: 'a', kind: 'widget' as const },
      { id: 'b', kind: 'connection' as const }
    ]
    const { nodes: placed, edges } = layoutWiringGraph(nodes, [
      { from: WIRING_CENTER_ID, to: 'a' },
      { from: WIRING_CENTER_ID, to: 'b' }
    ])
    expect(placed).toHaveLength(2)
    expect(edges).toHaveLength(2)
    for (const n of placed) {
      expect(near(Math.hypot(n.x - RADIAL_CENTER, n.y - RADIAL_CENTER), 36, 1e-6)).toBe(true)
    }
  })

  it('draws a chord between two neighbours without dropping the spokes', () => {
    const nodes = [
      { id: 'a', kind: 'widget' as const },
      { id: 'b', kind: 'widget' as const },
      { id: 'c', kind: 'connection' as const }
    ]
    const { edges } = layoutWiringGraph(nodes, [
      { from: WIRING_CENTER_ID, to: 'a' },
      { from: WIRING_CENTER_ID, to: 'b' },
      { from: WIRING_CENTER_ID, to: 'c' },
      { from: 'a', to: 'b', bidirectional: true }
    ])
    expect(edges).toHaveLength(4)
    const chord = edges.find((e) => e.from === 'a' && e.to === 'b')
    expect(chord?.bidirectional).toBe(true)
    // The control point is pulled off the straight midpoint so the chord
    // does not run through the hub.
    expect(chord).toBeTruthy()
    expect(near(chord!.cx, (chord!.x1 + chord!.x2) / 2)).toBe(false)
  })

  it('ignores an edge whose endpoint is not on the map', () => {
    const { edges } = layoutWiringGraph(
      [{ id: 'a', kind: 'widget' }],
      [{ from: WIRING_CENTER_ID, to: 'gone' }, { from: WIRING_CENTER_ID, to: 'a' }]
    )
    expect(edges).toHaveLength(1)
    expect(edges[0]!.to).toBe('a')
  })
})

// Dragging presentation nodes must update endpoints without changing the graph.
describe('manual node placement', () => {
  it('moves connected endpoints and ignores nonfinite positions', () => {
    const nodes = [{ id: 'a', kind: 'widget' as const }, { id: 'b', kind: 'connection' as const }]
    const graph = layoutWiringGraph(nodes, [{ from: 'a', to: 'b' }], { a: { x: 120, y: -10 }, b: { x: NaN, y: Infinity } })
    expect(graph.nodes.find(n => n.id === 'a')).toMatchObject({ x: 120, y: -10 })
    expect(graph.edges[0]).toMatchObject({ from: 'a', to: 'b', x1: 120, y1: -10 })
    expect(Number.isFinite(graph.edges[0]!.x2)).toBe(true)
  })
})
