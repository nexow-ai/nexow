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
}

/** Space left between a box's border and the end of its wire, for the arrowhead. */
export const WIRE_EDGE_GAP = 4

/**
 * The part of the centre-to-centre line between two boxes that is NOT under either box,
 * pulled back `gap` px from each border. Null when the boxes overlap or nearly touch
 * along that line — there is no visible stretch to draw, and an arrow there would
 * point at nothing.
 */
export function edgeSegment(a: Rect, b: Rect, gap = WIRE_EDGE_GAP): { x1: number, y1: number, x2: number, y2: number } | null {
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
  if ((to - from) * len < 12) return null
  return { x1: ax + dx * from, y1: ay + dy * from, x2: ax + dx * to, y2: ay + dy * to }
}
