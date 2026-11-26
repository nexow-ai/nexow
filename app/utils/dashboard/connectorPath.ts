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

/** How a connector runs when it doesn't say: horizontal and vertical legs with rounded
 *  90° corners — the board's house style. */
export const DEFAULT_ROUTE: BoardRoute = 'elbow'
/** How far an elbow leaves its box before it may turn (px). */
const STUB = 20
/** Corner radius of an elbow's bends (px), shrunk on short legs. */
const CORNER = 14

function resolveEnd(end: ConnectorEnd, toward: Pt): { p: Pt; side?: Side; rect?: PxRect } {
  if ('pt' in end) return { p: end.pt }
  const side = end.side && end.side !== 'auto' ? end.side : facingSide(end.rect, toward)
  return { p: anchorPoint(end.rect, side), side, rect: end.rect }
}

/** Is `q` ahead of `p` when travelling along `n`? */
const ahead = (p: Pt, n: Pt, q: Pt) => (q.x - p.x) * n.x + (q.y - p.y) * n.y > 0.5

/** A free coordinate on one axis between (or past) two boxes, for the cross leg of a
 *  route that has to go round them. `lo`/`hi` read a box's extent on that axis. */
function clearLine(a: number, b: number, ra: PxRect | undefined, rb: PxRect | undefined, lo: (r: PxRect) => number, hi: (r: PxRect) => number): number {
  if (ra && rb) {
    if (hi(ra) + 2 * STUB <= lo(rb)) return (hi(ra) + lo(rb)) / 2
    if (hi(rb) + 2 * STUB <= lo(ra)) return (hi(rb) + lo(ra)) / 2
    return Math.max(hi(ra), hi(rb)) + STUB
  }
  return Math.abs(a - b) > 2 * STUB ? (a + b) / 2 : Math.max(a, b) + 2 * STUB
}

/**
 * The bends of an orthogonal route from p0 (leaving side sa) to p1 (entering side sb).
 * Facing sides meet in one Z through the middle; same-facing sides make a C round the
 * outer one; back-to-back sides step out, go round both boxes, and come back in. An L
 * is used only when its corner lies ahead of both ends — never doubling back into a box.
 */
function elbowPoints(p0: Pt, sa: Side, ra: PxRect | undefined, p1: Pt, sb: Side, rb: PxRect | undefined): Pt[] {
  const n0 = NORMAL[sa]
  const n1 = NORMAL[sb]
  const s0 = { x: p0.x + n0.x * STUB, y: p0.y + n0.y * STUB }
  const s1 = { x: p1.x + n1.x * STUB, y: p1.y + n1.y * STUB }
  const ha = horizontal(sa)
  const hb = horizontal(sb)
  if (ha === hb) {
    // Both legs on the same axis: horizontal (x leads) or vertical (y leads).
    const X = ha ? 'x' : 'y'
    const Y = ha ? 'y' : 'x'
    const at = (main: number, cross: number): Pt => (ha ? { x: main, y: cross } : { x: cross, y: main })
    if (ahead(s0, n0, s1) && ahead(s1, n1, s0)) {
      const m = (p0[X] + p1[X]) / 2
      return [p0, at(m, p0[Y]), at(m, p1[Y]), p1]
    }
    if (sa === sb) {
      const m = n0[X] > 0 ? Math.max(s0[X], s1[X]) : Math.min(s0[X], s1[X])
      return [p0, at(m, p0[Y]), at(m, p1[Y]), p1]
    }
    const lo = (r: PxRect) => (ha ? r.y : r.x)
    const hi = (r: PxRect) => (ha ? r.y + r.h : r.x + r.w)
    const c = clearLine(p0[Y], p1[Y], ra, rb, lo, hi)
    return [p0, s0, at(s0[X], c), at(s1[X], c), s1, p1]
  }
  // One horizontal leg, one vertical: an L when it can, else via both stubs.
  const corner = ha ? { x: p1.x, y: p0.y } : { x: p0.x, y: p1.y }
  if (ahead(p0, n0, corner) && ahead(p1, n1, corner)) return [p0, corner, p1]
  return ha ? [p0, s0, { x: s0.x, y: s1.y }, s1, p1] : [p0, s0, { x: s1.x, y: s0.y }, s1, p1]
}

/** Drop repeated points and the middle of straight runs, so every point left is a bend. */
function simplify(pts: Pt[]): Pt[] {
  const out: Pt[] = []
  for (const p of pts) {
    const last = out[out.length - 1]
    if (last && Math.abs(last.x - p.x) < 0.5 && Math.abs(last.y - p.y) < 0.5) continue
    const prev = out[out.length - 2]
    if (prev && last && ((Math.abs(prev.x - last.x) < 0.5 && Math.abs(last.x - p.x) < 0.5) || (Math.abs(prev.y - last.y) < 0.5 && Math.abs(last.y - p.y) < 0.5))) {
      out[out.length - 1] = p
      continue
    }
    out.push(p)
  }
  return out
}

/** A polyline with each bend rounded by up to `r` px (never past half a leg). */
function roundedPath(pts: Pt[], r: number): string {
  const P = (p: Pt) => `${f(p.x)},${f(p.y)}`
  let d = `M${P(pts[0]!)}`
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1]!
    const p = pts[i]!
    const b = pts[i + 1]!
    const lin = Math.hypot(p.x - a.x, p.y - a.y) || 1
    const lout = Math.hypot(b.x - p.x, b.y - p.y) || 1
    const k = Math.min(r, lin / 2, lout / 2)
    d += ` L${P({ x: p.x - ((p.x - a.x) / lin) * k, y: p.y - ((p.y - a.y) / lin) * k })}`
    d += ` Q${P(p)} ${P({ x: p.x + ((b.x - p.x) / lout) * k, y: p.y + ((b.y - p.y) / lout) * k })}`
  }
  return `${d} L${P(pts[pts.length - 1]!)}`
}

const ref = (end: ConnectorEnd): Pt => ('pt' in end ? end.pt : center(end.rect))
const f = (n: number) => Math.round(n * 10) / 10

export function connectorRoute(a: ConnectorEnd, b: ConnectorEnd, route: BoardRoute = DEFAULT_ROUTE): ConnectorRoute {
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

  if (route === 'elbow') {
    const pts = simplify(elbowPoints(p0, sa, A.rect, p1, sb, B.rect))
    return { pts, d: roundedPath(pts, CORNER), mid: along(pts, 0.5) }
  }
  const pts = [p0, p1]
  return { pts, d: `M${f(p0.x)},${f(p0.y)} L${f(p1.x)},${f(p1.y)}`, mid: along(pts, 0.5) }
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
  const r = connectorRoute(ends[0], ends[1], el.route ?? DEFAULT_ROUTE)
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
