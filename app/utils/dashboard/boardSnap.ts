// Snap a dragged box (or a dragged selection's bounding box) to the edges and centres of
// the boxes around it. Pure, in canvas fractions; `thr` is the reach per axis (a few
// screen px, converted by the caller). Returns the nudge to add to the drag delta and
// where to draw the guide line on each axis that snapped.
import type { FracBox } from '~/utils/dashboard/connectorPath'

export interface Snap { dx: number; dy: number; gx?: number; gy?: number }

function best(own: number[], targets: number[], thr: number): { d: number; at?: number } {
  let d = 0
  let at: number | undefined
  let reach = thr
  for (const o of own) {
    for (const t of targets) {
      const dist = Math.abs(t - o)
      if (dist < reach) { reach = dist; d = t - o; at = t }
    }
  }
  return { d, at }
}

export function snapBox(moving: FracBox, others: readonly FracBox[], thr: { x: number; y: number }): Snap {
  if (!others.length) return { dx: 0, dy: 0 }
  const xs = (b: FracBox) => [b.fx, b.fx + b.fw / 2, b.fx + b.fw]
  const ys = (b: FracBox) => [b.fy, b.fy + b.fh / 2, b.fy + b.fh]
  const x = best(xs(moving), others.flatMap(xs), thr.x)
  const y = best(ys(moving), others.flatMap(ys), thr.y)
  return { dx: x.d, dy: y.d, ...(x.at !== undefined ? { gx: x.at } : {}), ...(y.at !== undefined ? { gy: y.at } : {}) }
}
