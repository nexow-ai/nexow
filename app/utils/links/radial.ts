// Pure polar geometry for the harness radial: evenly-spaced node positions on a
// circle, expressed in a 0–100 square coordinate space. That space matches both the
// SVG viewBox ("0 0 100 100") and the percentage-based HTML overlay
// (`left: x%`, `top: y%`), so the whole radial scales with its container with no JS
// measurement. Kept pure and unit-tested (test/utils/links/radial.test.ts).

export interface RadialPoint {
  /** 0-based index in the ring. */
  index: number
  /** Angle in radians (0 = +x, −π/2 = top). */
  angle: number
  /** X in the 0–100 space. */
  x: number
  /** Y in the 0–100 space. */
  y: number
}

/** Center of the radial (0–100 space). */
export const RADIAL_CENTER = 50
/** Ring radius in the 0–100 space (distance from center to a node). */
export const RADIAL_RADIUS = 38

/**
 * Positions for `n` nodes evenly spaced on the ring, the first at the top (−90°)
 * and going clockwise. Returns [] for n ≤ 0.
 */
export function harnessPositions(
  n: number,
  radius = RADIAL_RADIUS,
  center = RADIAL_CENTER
): RadialPoint[] {
  const points: RadialPoint[] = []
  for (let i = 0; i < n; i++) {
    const angle = (i * 2 * Math.PI) / n - Math.PI / 2
    points.push({
      index: i,
      angle,
      x: center + radius * Math.cos(angle),
      y: center + radius * Math.sin(angle)
    })
  }
  return points
}
