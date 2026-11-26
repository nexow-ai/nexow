// Where a bound connector runs. Pure geometry in canvas pixels: each end is a box
// (a board element, a widget, a group) with an optional side, or a free point. Used by
// the live canvas, the shared read-only view and the copilot planner, so an arrow is
// drawn the same everywhere.
import { endpointId, type BoardElement, type BoardElementDir, type BoardEndpoint, type BoardRoute, type BoardSide } from '~/utils/dashboard/boardElement'

export interface Pt { x: number; y: number }
export interface PxRect { x: number; y: number; w: number; h: number }
export type Side = Exclude<BoardSide, 'auto'>
export type ConnectorEnd = { rect: PxRect; side?: BoardSide } | { pt: Pt }

const center = (r: PxRect): Pt => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 })
const NORMAL: Record<Side, Pt> = { t: { x: 0, y: -1 }, b: { x: 0, y: 1 }, l: { x: -1, y: 0 }, r: { x: 1, y: 0 } }
const horizontal = (s: Side) => s === 'l' || s === 'r'

export function anchorPoint(r: PxRect, side: Side): Pt {
  const c = center(r)
  switch (side) {
    case 't': return { x: c.x, y: r.y }
    case 'b': return { x: c.x, y: r.y + r.h }
    case 'l': return { x: r.x, y: c.y }
    default: return { x: r.x + r.w, y: c.y }
  }
}

/** The side of `r` a line from its centre toward `p` leaves through. */
export function facingSide(r: PxRect, p: Pt): Side {
  const c = center(r)
  const dx = (p.x - c.x) / (r.w || 1)
  const dy = (p.y - c.y) / (r.h || 1)
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? 'r' : 'l'
  return dy >= 0 ? 'b' : 't'
}

/** The point `t` (0..1) of the way along a polyline, by length. */
function along(pts: Pt[], t: number): Pt {
  const segs: number[] = []
  let total = 0
  for (let i = 1; i < pts.length; i++) {
    const len = Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.y - pts[i - 1]!.y)
    segs.push(len)
    total += len
  }
  let left = total * t
  for (let i = 0; i < segs.length; i++) {
    if (left <= segs[i]! || i === segs.length - 1) {
      const k = segs[i]! ? Math.min(1, left / segs[i]!) : 0
      const a = pts[i]!
      const b = pts[i + 1]!
      return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k }
    }
    left -= segs[i]!
  }
  return pts[0]!
}

export interface ConnectorRoute {
  /** Every point the path passes through or bends toward (bounds use these). */
  pts: Pt[]
  /** SVG path data. */
  d: string
  /** Where the label sits. */
  mid: Pt
}

function resolveEnd(end: ConnectorEnd, toward: Pt): { p: Pt; side?: Side } {
  if ('pt' in end) return { p: end.pt }
  const side = end.side && end.side !== 'auto' ? end.side : facingSide(end.rect, toward)
  return { p: anchorPoint(end.rect, side), side }
}

const ref = (end: ConnectorEnd): Pt => ('pt' in end ? end.pt : center(end.rect))
const f = (n: number) => Math.round(n * 10) / 10

export function connectorRoute(a: ConnectorEnd, b: ConnectorEnd, route: BoardRoute = 'straight'): ConnectorRoute {
  const A = resolveEnd(a, ref(b))
  const B = resolveEnd(b, ref(a))
  const p0 = A.p
  const p1 = B.p
  // A free end has no side; it takes the dominant axis toward the other end.
  const dominant: Side = Math.abs(p1.x - p0.x) >= Math.abs(p1.y - p0.y)
    ? (p1.x >= p0.x ? 'r' : 'l')
    : (p1.y >= p0.y ? 'b' : 't')
  const opposite: Record<Side, Side> = { t: 'b', b: 't', l: 'r', r: 'l' }
  const sa = A.side ?? dominant
  const sb = B.side ?? opposite[dominant]

  if (route === 'curve') {
    const k = Math.max(30, Math.hypot(p1.x - p0.x, p1.y - p0.y) * 0.4)
    const c1 = { x: p0.x + NORMAL[sa].x * k, y: p0.y + NORMAL[sa].y * k }
    const c2 = { x: p1.x + NORMAL[sb].x * k, y: p1.y + NORMAL[sb].y * k }
    return {
      pts: [p0, c1, c2, p1],
      d: `M${f(p0.x)},${f(p0.y)} C${f(c1.x)},${f(c1.y)} ${f(c2.x)},${f(c2.y)} ${f(p1.x)},${f(p1.y)}`,
      // Cubic Bézier at t = 0.5.
      mid: {
        x: 0.125 * p0.x + 0.375 * c1.x + 0.375 * c2.x + 0.125 * p1.x,
        y: 0.125 * p0.y + 0.375 * c1.y + 0.375 * c2.y + 0.125 * p1.y
      }
    }
  }

  let pts: Pt[]
  if (route === 'elbow') {
    if (horizontal(sa) && horizontal(sb)) {
      const mx = (p0.x + p1.x) / 2
      pts = [p0, { x: mx, y: p0.y }, { x: mx, y: p1.y }, p1]
    } else if (!horizontal(sa) && !horizontal(sb)) {
      const my = (p0.y + p1.y) / 2
      pts = [p0, { x: p0.x, y: my }, { x: p1.x, y: my }, p1]
    } else if (horizontal(sa)) {
      pts = [p0, { x: p1.x, y: p0.y }, p1]
    } else {
      pts = [p0, { x: p0.x, y: p1.y }, p1]
    }
  } else {
    pts = [p0, p1]
  }
  return { pts, d: pts.map((p, i) => `${i ? 'L' : 'M'}${f(p.x)},${f(p.y)}`).join(' '), mid: along(pts, 0.5) }
}

/** The box around a route, `pad` px each side (room for the stroke and the head). */
export function routeBounds(pts: Pt[], pad: number): PxRect {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const p of pts) {
    x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y)
    x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y)
  }
  return { x: x0 - pad, y: y0 - pad, w: x1 - x0 + 2 * pad, h: y1 - y0 + 2 * pad }
}

/** The same end, `dx`/`dy` px over — re-route with shifted ends to draw inside a box. */
export function shiftEnd(end: ConnectorEnd, dx: number, dy: number): ConnectorEnd {
  if ('pt' in end) return { pt: { x: end.pt.x - dx, y: end.pt.y - dy } }
  return { rect: { ...end.rect, x: end.rect.x - dx, y: end.rect.y - dy }, side: end.side }
}

export interface FracBox { fx: number; fy: number; fw: number; fh: number }

/** Both ends of a bound connector in px, or null when it isn't bound (no from/to) or
 *  one of its boxes is gone — the caller then falls back to the stored box. */
export function connectorEnds(
  el: Pick<BoardElement, 'from' | 'to'>,
  boxes: ReadonlyMap<string, FracBox>,
  size: { w: number; h: number }
): [ConnectorEnd, ConnectorEnd] | null {
  if (!el.from || !el.to || !size.w || !size.h) return null
  const end = (e: BoardEndpoint): ConnectorEnd | null => {
    const id = endpointId(e)
    if (id) {
      const b = boxes.get(id)
      if (!b) return null
      return { rect: { x: b.fx * size.w, y: b.fy * size.h, w: b.fw * size.w, h: b.fh * size.h }, side: 'side' in e ? e.side : undefined }
    }
    const p = e as { x: number; y: number }
    return { pt: { x: p.x * size.w, y: p.y * size.h } }
  }
  const a = end(el.from)
  const b = end(el.to)
  return a && b ? [a, b] : null
}

/** Stroke room around a connector's path, so its head and a fat stroke aren't clipped. */
export const connectorPad = (thickness = 2) => Math.max(12, thickness * 4)

/**
 * The box a bound connector occupies, in fractions, plus the legacy `dir`/`reverse` an
 * older client (which draws a straight line corner to corner) needs to point it the
 * right way. Stored on the element so every reader of fx…fh sees where it really is.
 */
export function connectorCache(
  el: Pick<BoardElement, 'from' | 'to' | 'route' | 'thickness' | 'content'>,
  boxes: ReadonlyMap<string, FracBox>,
  size: { w: number; h: number }
): (FracBox & { dir: BoardElementDir; reverse: boolean }) | null {
  const ends = connectorEnds(el, boxes, size)
  if (!ends) return null
  const r = connectorRoute(ends[0], ends[1], el.route ?? 'straight')
  const b = routeBounds(r.pts, connectorPad(el.thickness))
  const p0 = r.pts[0]!
  const p1 = r.pts[r.pts.length - 1]!
  const w = Math.abs(p1.x - p0.x)
  const h = Math.abs(p1.y - p0.y)
  const dir: BoardElementDir = w < 8 ? 'v' : h < 8 ? 'h' : (p1.x > p0.x) === (p1.y > p0.y) ? 'dd' : 'du'
  // A reader that centres the label in the box (the shared view, an older client) would
  // wrap it one letter per line on a thin vertical arrow: give a labelled box room. The
  // line is drawn down the middle either way, so the widening is invisible.
  let fx = b.x / size.w
  let fw = b.w / size.w
  const label = (el.content ?? '').trim()
  if (label) {
    const want = Math.min(0.2, Math.max(0.08, label.length * 0.012))
    if (fw < want) {
      fx += fw / 2 - want / 2
      fw = want
    }
  }
  return {
    fx: Math.max(0, fx),
    fy: Math.max(0, b.y / size.h),
    fw,
    fh: b.h / size.h,
    dir,
    reverse: dir === 'v' ? p1.y < p0.y : p1.x < p0.x
  }
}
