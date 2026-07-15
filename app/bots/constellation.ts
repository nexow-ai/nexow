// The living-constellation layout — the pure geometry behind Mission Control's hero
// canvas, where the whole fleet is drawn as an "alive assemble of bots". Mirrors the
// discipline of app/agents/radial.ts and app/bots/builder.ts: DOM-free, deterministic,
// in a 0–100 square space (shared by the SVG viewBox + the percentage HTML overlay),
// with no JS measurement. Unit-tested (test/bots/constellation.test.ts).
//
// Design choices (why this shape):
//   • Golden-angle phyllotaxis (the sunflower spiral) — an even, organic packing for
//     ANY count, so 1 / 5 / 20 / 50 bots all look intentional, not gridded.
//   • Indexed by the caller's stable order (created_at asc): a bot's position is a
//     pure function of its index, so ADDING a bot never moves the existing ones — the
//     fleet visibly "grows outward". Status must NOT feed position (it flips ok↔error
//     every run and would teleport nodes); it drives aura/pulse only, in the node.
//   • Radius is a BOUNDED asymptote of √index, so the constellation always stays
//     inside the box no matter how large the fleet grows — no hard clamp, so outer
//     radii stay distinct (the spiral keeps expanding, just ever more gently).

/** The golden angle in radians (≈137.5°) — successive nodes step this far around. */
export const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5))

/** Center of the 0–100 square. The oldest bot (index 0) anchors it as the nucleus. */
export const CONSTELLATION_CENTER = 50

export interface ConstellationOpts {
  /** Max radius from center (0–100 space). Radii approach but never reach it, so the
   *  fleet stays inside the box (leaving room for node size + labels) for any n. */
  maxRadius?: number
  /** Early-growth rate — higher fills the canvas faster for small fleets. */
  growth?: number
}

export interface ConstellationPoint {
  id: string
  index: number
  x: number
  y: number
  /** 0 (center) → ~1 (rim). Lets the node render smaller/dimmer with depth. */
  ringT: number
}

const DEFAULT_MAX_RADIUS = 36
const DEFAULT_GROWTH = 0.85

/** Place `ids` (in a STABLE order — created_at ascending) on the phyllotaxis spiral.
 *  Position depends only on each id's index, so appending an id leaves every existing
 *  point untouched. Returns points in the same order as `ids`. */
export function constellationLayout(ids: string[], opts: ConstellationOpts = {}): ConstellationPoint[] {
  const maxRadius = opts.maxRadius ?? DEFAULT_MAX_RADIUS
  const growth = opts.growth ?? DEFAULT_GROWTH
  return ids.map((id, index) => {
    const angle = index * GOLDEN_ANGLE
    // Bounded asymptote: r → maxRadius as index → ∞, r = 0 at index 0. Monotonic and
    // distinct per index, so no two nodes ever share a radius.
    const g = growth * Math.sqrt(index)
    const r = maxRadius * (g / (1 + g))
    return {
      id,
      index,
      x: CONSTELLATION_CENTER + r * Math.cos(angle),
      y: CONSTELLATION_CENTER + r * Math.sin(angle),
      ringT: maxRadius === 0 ? 0 : r / maxRadius
    }
  })
}

/** Node scale factor (1 = full) that shrinks as the fleet grows, so a big
 *  constellation stays legible without overlap. Position stays append-stable; only
 *  SIZE breathes (a smooth, non-disorienting change, animated by the node's CSS). */
export function constellationNodeScale(count: number): number {
  const FULL_UP_TO = 8
  const MIN = 0.58
  const MIN_AT = 40
  if (count <= FULL_UP_TO) return 1
  if (count >= MIN_AT) return MIN
  return 1 - ((count - FULL_UP_TO) / (MIN_AT - FULL_UP_TO)) * (1 - MIN)
}

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v)

/** Map a bot's schedule (heartbeat cadence, in ms) to a VISUAL pulse duration in the
 *  2s–8s band: a fast cadence (5m) pulses quick and lively, a slow one (1d) breathes
 *  slowly. Log-scaled between the 5m…1d range. Null (unschedulable) → a calm default. */
export function pulseDurationMs(scheduleMs: number | null): number {
  if (!scheduleMs || scheduleMs <= 0) return 6000
  const MIN = 5 * 60_000 // 5m
  const MAX = 24 * 60 * 60_000 // 1d
  const t = clamp01((Math.log(scheduleMs) - Math.log(MIN)) / (Math.log(MAX) - Math.log(MIN)))
  return 2000 + t * 6000
}
