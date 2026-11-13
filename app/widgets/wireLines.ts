// What a wire looks like on the canvas: which way it carries, and where its line runs.
//
// A wire used to be drawn centre-to-centre BEHIND the boxes — so almost all of it was
// hidden, and what showed (the gap between two boxes) said nothing about direction. A
// list that drives a chart and two widgets that mirror each other drew the same stroke.
// Now the visible segment runs edge to edge, so an arrowhead at either end lands on a
// box's border where it can be seen, and the direction comes from the wire's own code.

import { scanWireTopics } from '~/widgets/busTopics'

export interface WireDirection {
  /** Carries A (source) → B (target). */
  ab: boolean
  /** Carries B → A. */
  ba: boolean
}

/**
 * Which way a wire carries, read from its connect() code: `ctx.fromA` / `ctx.toB` mean
 * A → B, `ctx.fromB` / `ctx.toA` mean B → A. Code that names a topic with an expression
 * or calls neither side falls back to the wire's `bidirectional` setting, which is what
 * the generator was asked for.
 */
export function wireDirection(code: string, bidirectional: boolean): WireDirection {
  const w = scanWireTopics(code)
  const ab = w.fromA.length > 0 || w.toB.length > 0
  const ba = w.fromB.length > 0 || w.toA.length > 0
  if (w.dynamic || (!ab && !ba)) return { ab: true, ba: bidirectional }
  return { ab, ba }
}

export interface Rect { x: number, y: number, w: number, h: number }

/** One wire as the canvas draws it, (x1, y1) at the source's edge, (x2, y2) at the target's. */
export interface WireLine {
  id: string
  /** Enabled and has code — solid; otherwise dashed and faint. */
  live: boolean
  /** Arrowhead at the target end (carries A → B). */
  ab: boolean
  /** Arrowhead at the source end (carries B → A). */
  ba: boolean
  /** The target widget's id: a delivery INTO it travels A → B, any other B → A. */
  targetId: string
  x1: number
  y1: number
  x2: number
  y2: number
  /** Drawn as a badge on two neighbours' shared border, not a line (see edgeSegment). */
  seam?: boolean
}

/** Space left between a box's border and the end of its wire, for the arrowhead. */
export const WIRE_EDGE_GAP = 4

/** Boxes this close (or overlapping this little) count as NEIGHBOURS sharing a border. */
const SEAM_MAX_GAP = 24
const SEAM_MAX_OVERLAP = 2
/** The shared border must run at least this far for a badge to sit on it. */
const SEAM_MIN_RUN = 16
/** Half-length of a seam's segment — it only carries a position and a direction. */
const SEAM_HALF = 6

/**
 * Where a wire between two NEIGHBOURING boxes sits: on their shared border, a third of
 * the way along it (the middle is where the resize grip and the link port are drawn),
 * as a short segment pointing from A's side to B's. Null for boxes that are not side by
 * side or stacked — overlapping windows, or boxes that only meet at a corner.
 */
function seamSegment(a: Rect, b: Rect): WireSegment | null {
  const run = (a0: number, a1: number, b0: number, b1: number) => [Math.max(a0, b0), Math.min(a1, b1)] as const
  const gapBetween = (a0: number, a1: number, b0: number, b1: number) => Math.max(b0 - a1, a0 - b1)
  const near = (g: number) => g >= -SEAM_MAX_OVERLAP && g <= SEAM_MAX_GAP

  const [y0, y1] = run(a.y, a.y + a.h, b.y, b.y + b.h)
  const gx = gapBetween(a.x, a.x + a.w, b.x, b.x + b.w)
  if (near(gx) && y1 - y0 >= SEAM_MIN_RUN) {
    const sign = b.x > a.x ? 1 : -1
    const x = sign > 0 ? (a.x + a.w + b.x) / 2 : (a.x + b.x + b.w) / 2
    const y = y0 + (y1 - y0) / 3
    return { x1: x - sign * SEAM_HALF, y1: y, x2: x + sign * SEAM_HALF, y2: y, seam: true }
  }
  const [x0, x1] = run(a.x, a.x + a.w, b.x, b.x + b.w)
  const gy = gapBetween(a.y, a.y + a.h, b.y, b.y + b.h)
  if (near(gy) && x1 - x0 >= SEAM_MIN_RUN) {
    const sign = b.y > a.y ? 1 : -1
    const y = sign > 0 ? (a.y + a.h + b.y) / 2 : (a.y + b.y + b.h) / 2
    const x = x0 + (x1 - x0) / 3
    return { x1: x, y1: y - sign * SEAM_HALF, x2: x, y2: y + sign * SEAM_HALF, seam: true }
  }
  return null
}

export interface WireSegment {
  x1: number
  y1: number
  x2: number
  y2: number
  /** Neighbouring boxes: no line between them to draw, so a badge on their border. */
  seam?: boolean
}

/**
 * The part of the centre-to-centre line between two boxes that is NOT under either box,
 * pulled back `gap` px from each border.
 *
 * Boxes that touch or nearly touch leave no stretch to draw — and an auto-laid-out
 * screen is tiled with no gaps at all, so there EVERY wire between neighbours used to be
 * invisible. Those get a seam segment instead (see seamSegment), drawn as a badge on the
 * shared border. Null only when the boxes overlap or meet at a corner.
 */
export function edgeSegment(a: Rect, b: Rect, gap = WIRE_EDGE_GAP): WireSegment | null {
  const ax = a.x + a.w / 2
  const ay = a.y + a.h / 2
  const bx = b.x + b.w / 2
  const by = b.y + b.h / 2
  const dx = bx - ax
  const dy = by - ay
  const len = Math.hypot(dx, dy)
  if (len < 1) return null
  // Fraction of the centre line spent inside a box of half-size (hw, hh): the ray leaves
  // through whichever side it reaches first.
  const inside = (hw: number, hh: number) =>
    Math.min(dx ? hw / Math.abs(dx) : Infinity, dy ? hh / Math.abs(dy) : Infinity)
  const from = inside(a.w / 2, a.h / 2) + gap / len
  const to = 1 - inside(b.w / 2, b.h / 2) - gap / len
  // Shorter than an arrowhead or two: the boxes overlap or all but touch.
  if ((to - from) * len < 12) return seamSegment(a, b)
  return { x1: ax + dx * from, y1: ay + dy * from, x2: ax + dx * to, y2: ay + dy * to }
}
