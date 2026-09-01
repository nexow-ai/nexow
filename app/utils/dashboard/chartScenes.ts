// The random background-scene library behind the app's empty surfaces.
//
// An empty widget (EmptyHero) and an empty screen (DashboardAddPalette's host)
// used to dress themselves from one tiny pool — a few blurred glow orbs and a
// random gradient pair. This module is that idea grown up: a library of animated
// DATA-CHART scenes — 2D (candles, lines, bars, donut, radar, heatmap, scatter,
// order-book depth, gauge) and 3D (spinning wireframe cube, isometric bar grid,
// wireframe globe, layered ribbon) — rolled at random per mount so every blank
// surface looks like a different living dashboard.
//
// Pure data only: each roll fabricates the scene's numbers (a candle walk, bar
// heights, heat cells…) and picks its accent pair; CommonAmbientChartScene.vue
// turns a roll into SVG/CSS. `rand` is injectable so tests are deterministic.

/** The shared accent pool — the same nine hues EmptyHero's orbs and the add
 *  palette's CTA gradient have always rolled from. One list, three consumers. */
export const SCENE_COLORS = [
  '#ec4899', // pink
  '#ef4444', // red
  '#22c55e', // green
  '#3b82f6', // blue
  '#84cc16', // lime
  '#a855f7', // violet
  '#22d3ee', // cyan
  '#f97316', // orange
  '#eab308' // yellow
] as const

export type Rand = () => number

export function pickRandom<T>(items: readonly T[], rand: Rand = Math.random): T {
  return items[Math.floor(rand() * items.length)]!
}

export function randomBetween(min: number, max: number, rand: Rand = Math.random): number {
  return min + rand() * (max - min)
}

function int(min: number, max: number, rand: Rand): number {
  return Math.floor(randomBetween(min, max + 1, rand))
}

/** Every scene the library can roll. 2D charts first, then the 3D family. */
export const CHART_SCENE_KINDS = [
  'candles',
  'lines',
  'bars',
  'donut',
  'radar',
  'heatmap',
  'scatter',
  'depth',
  'gauge',
  'cube',
  'bars3d',
  'globe',
  'ribbon'
] as const

export type ChartSceneKind = (typeof CHART_SCENE_KINDS)[number]

export interface CandlePoint {
  /** All values 0..1 of the plot height. */
  open: number
  close: number
  high: number
  low: number
  up: boolean
}

export interface ScatterPoint {
  x: number
  y: number
  r: number
}

export interface ChartScene {
  kind: ChartSceneKind
  /** Accent pair for the scene's inks (never the same hue twice). */
  colorA: string
  colorB: string
  /** Master loop duration (s) — each renderer derives its own beats from it. */
  dur: number
  candles?: CandlePoint[]
  /** 2–3 series of 0..1 points, evenly spaced on x. */
  series?: number[][]
  bars?: number[]
  /** Donut segment fractions, sum 1. */
  segments?: number[]
  /** Radar axis values 0.35..1. */
  values?: number[]
  heat?: { rows: number; cols: number; cells: number[] }
  points?: ScatterPoint[]
  /** Mirrored cumulative depth steps, 0..1 each side. */
  depth?: { bids: number[]; asks: number[] }
  /** Gauge needle target 0..1. */
  value?: number
  /** Isometric column grid, row-major heights 0..1. */
  grid?: { n: number; heights: number[] }
  /** Ribbon layers: 3–4 series of 0..1 points. */
  layers?: number[][]
}

function accentPair(rand: Rand): { colorA: string; colorB: string } {
  const colorA = pickRandom(SCENE_COLORS, rand)
  let colorB = pickRandom(SCENE_COLORS, rand)
  while (colorB === colorA) colorB = pickRandom(SCENE_COLORS, rand)
  return { colorA, colorB }
}

/** A bounded random walk — the shape every fake market series is cut from. */
function walk(n: number, rand: Rand, volatility = 0.14): number[] {
  const out: number[] = []
  let v = randomBetween(0.3, 0.7, rand)
  for (let i = 0; i < n; i++) {
    v = Math.min(0.95, Math.max(0.05, v + randomBetween(-volatility, volatility, rand)))
    out.push(v)
  }
  return out
}

function rollCandles(rand: Rand): CandlePoint[] {
  const closes = walk(int(10, 16, rand), rand)
  let prev = closes[0]!
  return closes.map((close) => {
    const open = prev
    prev = close
    const top = Math.max(open, close)
    const bottom = Math.min(open, close)
    return {
      open,
      close,
      high: Math.min(0.98, top + randomBetween(0.01, 0.08, rand)),
      low: Math.max(0.02, bottom - randomBetween(0.01, 0.08, rand)),
      up: close >= open
    }
  })
}

function normalized(parts: number[]): number[] {
  const sum = parts.reduce((a, b) => a + b, 0)
  return parts.map(p => p / sum)
}

/**
 * Roll one scene. Pass `kind` to force a specific chart (the component tests and
 * any future "shuffle" affordance); otherwise the whole library is fair game.
 */
export function rollChartScene(rand: Rand = Math.random, kind?: ChartSceneKind): ChartScene {
  const k = kind ?? pickRandom(CHART_SCENE_KINDS, rand)
  const scene: ChartScene = {
    kind: k,
    ...accentPair(rand),
    dur: randomBetween(6, 11, rand)
  }
  switch (k) {
    case 'candles':
      scene.candles = rollCandles(rand)
      break
    case 'lines':
      scene.series = Array.from({ length: int(2, 3, rand) }, () => walk(int(9, 14, rand), rand))
      break
    case 'bars':
      scene.bars = Array.from({ length: int(7, 12, rand) }, () => randomBetween(0.15, 1, rand))
      break
    case 'donut':
      scene.segments = normalized(Array.from({ length: int(3, 5, rand) }, () => randomBetween(0.6, 2, rand)))
      break
    case 'radar':
      scene.values = Array.from({ length: int(5, 7, rand) }, () => randomBetween(0.35, 1, rand))
      break
    case 'heatmap': {
      const rows = int(4, 6, rand)
      const cols = int(7, 10, rand)
      scene.heat = {
        rows,
        cols,
        cells: Array.from({ length: rows * cols }, () => randomBetween(0.05, 1, rand))
      }
      break
    }
    case 'scatter':
      scene.points = Array.from({ length: int(14, 24, rand) }, () => ({
        x: randomBetween(0.04, 0.96, rand),
        y: randomBetween(0.08, 0.92, rand),
        r: randomBetween(0.6, 2.6, rand)
      }))
      break
    case 'depth': {
      const steps = int(6, 9, rand)
      const side = () => {
        let level = randomBetween(0.15, 0.35, rand)
        return Array.from({ length: steps }, () => {
          level = Math.min(1, level + randomBetween(0.04, 0.18, rand))
          return level
        })
      }
      scene.depth = { bids: side(), asks: side() }
      break
    }
    case 'gauge':
      scene.value = randomBetween(0.25, 0.9, rand)
      break
    case 'cube':
      // Pure geometry — the renderer owns the wireframe; nothing to fabricate.
      break
    case 'bars3d': {
      const n = int(4, 5, rand)
      scene.grid = { n, heights: Array.from({ length: n * n }, () => randomBetween(0.15, 1, rand)) }
      break
    }
    case 'globe':
      // Meridian sweep + blinking stations; stations are rolled by the renderer
      // from fixed latitudes, so geometry stays in one place.
      break
    case 'ribbon':
      scene.layers = Array.from({ length: int(3, 4, rand) }, () => walk(int(10, 14, rand), rand, 0.1))
      break
  }
  return scene
}
