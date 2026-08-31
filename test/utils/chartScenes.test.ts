// The random background-scene library: what matters is that every kind is
// reachable, every roll's numbers stay inside the plot (a value above 1 draws
// outside the viewBox and under the hero copy), and an injected rand makes the
// roll deterministic — the renderer never has to defend against bad geometry.

import { describe, expect, it } from 'vitest'
import {
  CHART_SCENE_KINDS,
  rollChartScene,
  SCENE_COLORS,
  type ChartSceneKind,
  type Rand
} from '~/utils/dashboard/chartScenes'

/** A tiny deterministic LCG so assertions never flake. */
function seeded(seed = 42): Rand {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 2 ** 32
  }
}

const inUnit = (v: number) => v >= 0 && v <= 1

describe('chartScenes', () => {
  it('can roll every kind on demand, with data for the kinds that need it', () => {
    const rand = seeded()
    for (const kind of CHART_SCENE_KINDS) {
      const s = rollChartScene(rand, kind)
      expect(s.kind).toBe(kind)
      expect(SCENE_COLORS).toContain(s.colorA)
      expect(SCENE_COLORS).toContain(s.colorB)
      expect(s.colorA).not.toBe(s.colorB)
      expect(s.dur).toBeGreaterThanOrEqual(6)
      expect(s.dur).toBeLessThanOrEqual(11)
    }
  })

  it('keeps every fabricated value inside the unit plot', () => {
    const rand = seeded(7)
    for (let round = 0; round < 40; round++) {
      const s = rollChartScene(rand)
      for (const c of s.candles ?? []) {
        expect([c.open, c.close, c.high, c.low].every(inUnit), s.kind).toBe(true)
        expect(c.high).toBeGreaterThanOrEqual(Math.max(c.open, c.close))
        expect(c.low).toBeLessThanOrEqual(Math.min(c.open, c.close))
      }
      for (const series of [...(s.series ?? []), ...(s.layers ?? [])]) {
        expect(series.every(inUnit), s.kind).toBe(true)
      }
      expect((s.bars ?? []).every(inUnit), s.kind).toBe(true)
      expect((s.values ?? []).every(inUnit), s.kind).toBe(true)
      expect((s.heat?.cells ?? []).every(inUnit), s.kind).toBe(true)
      expect((s.grid?.heights ?? []).every(inUnit), s.kind).toBe(true)
      for (const side of [s.depth?.bids ?? [], s.depth?.asks ?? []]) {
        expect(side.every(inUnit), s.kind).toBe(true)
      }
      if (s.value != null) expect(inUnit(s.value)).toBe(true)
    }
  })

  it('sums donut segments to one', () => {
    const s = rollChartScene(seeded(3), 'donut')
    const sum = s.segments!.reduce((a, b) => a + b, 0)
    expect(sum).toBeCloseTo(1, 6)
  })

  it('shapes the heatmap grid to rows × cols and the iso grid to n²', () => {
    const heat = rollChartScene(seeded(9), 'heatmap').heat!
    expect(heat.cells).toHaveLength(heat.rows * heat.cols)
    const grid = rollChartScene(seeded(9), 'bars3d').grid!
    expect(grid.heights).toHaveLength(grid.n * grid.n)
  })

  it('reaches many kinds over free rolls — the library actually is random', () => {
    const rand = seeded(11)
    const seen = new Set<ChartSceneKind>()
    for (let i = 0; i < 120; i++) seen.add(rollChartScene(rand).kind)
    expect(seen.size).toBeGreaterThanOrEqual(CHART_SCENE_KINDS.length - 2)
  })

  it('is deterministic under an injected rand', () => {
    const a = rollChartScene(seeded(21))
    const b = rollChartScene(seeded(21))
    expect(a).toEqual(b)
  })
})
