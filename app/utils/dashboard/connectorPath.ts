// Where a bound connector runs. Pure geometry in canvas pixels: each end is a box
// (a board element, a widget, a group) with an optional side, or a free point. Used by
// the live canvas, the shared read-only view and the copilot planner, so an arrow is
// drawn the same everywhere.
import { endpointId, type BoardElement, type BoardElementDir, type BoardEndpoint, type BoardRoute, type BoardSide } from '~/utils/dashboard/boardElement'

export interface Pt { x: number; y: number }
export interface PxRect { x: number; y: number; w: number; h: number }
export type Side = Exclude<BoardSide, 'auto'>
/** A connector end: a box (with an optional side, and `port` — where along that side,
 *  -0.5..0.5 from its middle — when several connectors share it) or a free point. */
export type ConnectorEnd = { rect: PxRect; side?: BoardSide; port?: number } | { pt: Pt }

const center = (r: PxRect): Pt => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 })
const NORMAL: Record<Side, Pt> = { t: { x: 0, y: -1 }, b: { x: 0, y: 1 }, l: { x: -1, y: 0 }, r: { x: 1, y: 0 } }
const horizontal = (s: Side) => s === 'l' || s === 'r'
const opposite: Record<Side, Side> = { t: 'b', b: 't', l: 'r', r: 'l' }

export function anchorPoint(r: PxRect, side: Side, port = 0): Pt {
  const c = center(r)
  switch (side) {
    case 't': return { x: c.x + port * r.w, y: r.y }
    case 'b': return { x: c.x + port * r.w, y: r.y + r.h }
    case 'l': return { x: r.x, y: c.y + port * r.h }
    default: return { x: r.x + r.w, y: c.y + port * r.h }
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

/** The side a box end leaves through: the one it names, else the one facing `toward`. */
const endSide = (end: { rect: PxRect; side?: BoardSide }, toward: Pt): Side =>
  end.side && end.side !== 'auto' ? end.side : facingSide(end.rect, toward)

function resolveEnd(end: ConnectorEnd, toward: Pt): { p: Pt; side?: Side; rect?: PxRect } {
  if ('pt' in end) return { p: end.pt }
  const side = endSide(end, toward)
  return { p: anchorPoint(end.rect, side, end.port ?? 0), side, rect: end.rect }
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

// ---- Routing round what's in the way -------------------------------------------------

/** Clearance a detour keeps from a box it goes round (px); under STUB, so a stub never
 *  starts inside the clearance of its own box. */
const GAP = 14
/** What one bend costs the search, in px of length: fewer, longer legs read better. */
const BEND = 40
/** The most boxes one detour considers (the nearest first). */
const MAX_OBSTACLES = 48
const DX = [1, 0, -1, 0]
const DY = [0, 1, 0, -1]
const DIR: Record<Side, number> = { r: 0, b: 1, l: 2, t: 3 }

const inflate = (r: PxRect, g: number): PxRect => ({ x: r.x - g, y: r.y - g, w: r.w + 2 * g, h: r.h + 2 * g })
const overlaps = (a: PxRect, b: PxRect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
const inside = (p: Pt, r: PxRect) => p.x > r.x && p.x < r.x + r.w && p.y > r.y && p.y < r.y + r.h
/** Does the axis-aligned segment a→b pass through r's interior? (Running along its edge doesn't.) */
function cuts(a: Pt, b: Pt, r: PxRect): boolean {
  return Math.max(a.x, b.x) > r.x && Math.min(a.x, b.x) < r.x + r.w && Math.max(a.y, b.y) > r.y && Math.min(a.y, b.y) < r.y + r.h
}
const cutsAny = (pts: Pt[], rs: PxRect[]) => rs.find((r) => pts.some((p, i) => i > 0 && cuts(pts[i - 1]!, p, r)))

/**
 * The cheapest orthogonal path from stub s0 (heading d0) to stub s1 (arriving heading
 * d1) that keeps out of every block: a search over the lanes just outside each block
 * plus the stubs' own lines, costed by length plus BEND per turn. Null when boxed in.
 */
function detour(s0: Pt, d0: number, s1: Pt, d1: number, blocks: PxRect[]): Pt[] | null {
  const lanes = (a: number, b: number, lo: (r: PxRect) => number, hi: (r: PxRect) => number) => {
    const v = new Set([a, b, (a + b) / 2])
    for (const r of blocks) { v.add(lo(r)); v.add(hi(r)) }
    return [...v].sort((p, q) => p - q)
  }
  const xs = lanes(s0.x, s1.x, (r) => r.x, (r) => r.x + r.w)
  const ys = lanes(s0.y, s1.y, (r) => r.y, (r) => r.y + r.h)
  const nx = xs.length
  const ny = ys.length
  const node = (i: number, j: number) => i * ny + j
  const at = (n: number): Pt => ({ x: xs[Math.floor(n / ny)]!, y: ys[n % ny]! })
  const start = node(xs.indexOf(s0.x), ys.indexOf(s0.y))
  const goal = node(xs.indexOf(s1.x), ys.indexOf(s1.y))
  // Whether the step from a node one lane over (dir 0 = right, 1 = down) is clear,
  // worked out the first time the search asks: 0 unknown, 1 clear, 2 blocked.
  const step = [new Uint8Array(nx * ny), new Uint8Array(nx * ny)]
  const clear = (n: number, k: number): boolean => {
    const axis = k % 2
    const from = k < 2 ? n : n - (axis ? 1 : ny)
    const memo = step[axis]!
    if (!memo[from]) memo[from] = cutsAny([at(from), at(from + (axis ? 1 : ny))], blocks) ? 2 : 1
    return memo[from] === 1
  }
  const dist = new Float64Array(nx * ny * 4).fill(Infinity)
  const prev = new Int32Array(nx * ny * 4).fill(-1)
  // A binary heap of [cost, state].
  const heap: Array<[number, number]> = []
  const push = (c: number, s: number) => {
    heap.push([c, s])
    for (let i = heap.length - 1; i > 0;) {
      const p = (i - 1) >> 1
      if (heap[p]![0] <= heap[i]![0]) break
      ;[heap[p], heap[i]] = [heap[i]!, heap[p]!]
      i = p
    }
  }
  const pop = (): [number, number] => {
    const top = heap[0]!
    const last = heap.pop()!
    if (heap.length) {
      heap[0] = last
      for (let i = 0; ;) {
        const l = 2 * i + 1
        const r = l + 1
        let m = i
        if (l < heap.length && heap[l]![0] < heap[m]![0]) m = l
        if (r < heap.length && heap[r]![0] < heap[m]![0]) m = r
        if (m === i) break
        ;[heap[m], heap[i]] = [heap[i]!, heap[m]!]
        i = m
      }
    }
    return top
  }
  dist[start * 4 + d0] = 0
  push(0, start * 4 + d0)
  let best = Infinity
  let bestState = -1
  while (heap.length) {
    const [c, s] = pop()
    if (c > dist[s]! || c >= best) continue
    const n = s >> 2
    const d = s & 3
    if (n === goal) {
      const total = c + (d === d1 ? 0 : BEND)
      if (total < best) { best = total; bestState = s }
      continue
    }
    const i = Math.floor(n / ny)
    const j = n % ny
    for (let k = 0; k < 4; k++) {
      if (k === (d + 2) % 4) continue
      const ni = i + DX[k]!
      const nj = j + DY[k]!
      if (ni < 0 || nj < 0 || ni >= nx || nj >= ny || !clear(n, k)) continue
      const m = node(ni, nj)
      const cost = c + Math.abs(xs[ni]! - xs[i]!) + Math.abs(ys[nj]! - ys[j]!) + (k === d ? 0 : BEND)
      const ms = m * 4 + k
      if (cost < dist[ms]!) {
        dist[ms] = cost
        prev[ms] = s
        push(cost, ms)
      }
    }
  }
  if (bestState < 0) return null
  const out: Pt[] = []
  for (let s = bestState; s >= 0; s = prev[s]!) out.push(at(s >> 2))
  return out.reverse()
}

/**
 * An elbow route that goes round the boxes in its way: the plain route when it's clear,
 * else a detour searched through the lanes round every box near it (widening the set
 * when the detour itself runs into one further out).
 */
function avoidingElbow(p0: Pt, sa: Side, ra: PxRect | undefined, p1: Pt, sb: Side, rb: PxRect | undefined, obstacles: PxRect[]): Pt[] {
  const plain = simplify(elbowPoints(p0, sa, ra, p1, sb, rb))
  if (!obstacles.length || !cutsAny(plain, obstacles)) return plain
  const s0 = { x: p0.x + NORMAL[sa].x * STUB, y: p0.y + NORMAL[sa].y * STUB }
  const s1 = { x: p1.x + NORMAL[sb].x * STUB, y: p1.y + NORMAL[sb].y * STUB }
  const own = [ra, rb].filter((r): r is PxRect => !!r).map((r) => inflate(r, GAP))
  // Nearest first, so the cap drops the far ones.
  const mid = { x: (s0.x + s1.x) / 2, y: (s0.y + s1.y) / 2 }
  // A box hard by an end gets less clearance (down to none) so the stub stays outside it;
  // one the stub starts inside (overlapping boxes) is left out.
  const pool = obstacles
    .map((r) => [GAP, GAP / 3, 0].map((g) => inflate(r, g)).find((q) => !inside(s0, q) && !inside(s1, q)))
    .filter((r): r is PxRect => !!r)
    .sort((a, b) => Math.hypot(a.x + a.w / 2 - mid.x, a.y + a.h / 2 - mid.y) - Math.hypot(b.x + b.w / 2 - mid.x, b.y + b.h / 2 - mid.y))
    .slice(0, MAX_OBSTACLES)
  const span = inflate(routeBounds([s0, s1], 0), GAP * 3)
  const used = pool.filter((r) => overlaps(r, span))
  let path: Pt[] | null = null
  for (let round = 0; round < 4; round++) {
    path = detour(s0, DIR[sa], s1, DIR[opposite[sb]], [...own, ...used])
    if (!path) return plain
    const hit = pool.filter((r) => !used.includes(r) && cutsAny(path!, [r]))
    if (!hit.length) break
    used.push(...hit)
  }
  return path ? simplify([p0, ...path, p1]) : plain
}

const ref = (end: ConnectorEnd): Pt => ('pt' in end ? end.pt : center(end.rect))
const f = (n: number) => Math.round(n * 10) / 10

/** The SVG path through a route's points (a curve's are its Bézier controls). */
function pathData(route: BoardRoute, pts: Pt[]): string {
  const [p0, c1, c2] = pts
  const p1 = pts[pts.length - 1]!
  if (route === 'curve' && pts.length === 4) return `M${f(p0!.x)},${f(p0!.y)} C${f(c1!.x)},${f(c1!.y)} ${f(c2!.x)},${f(c2!.y)} ${f(p1.x)},${f(p1.y)}`
  if (route === 'elbow') return roundedPath(pts, CORNER)
  return `M${f(p0!.x)},${f(p0!.y)} L${f(p1.x)},${f(p1.y)}`
}

/** `obstacles` are boxes (px) an elbow goes round instead of through; a straight line
 *  or a curve takes the path it was asked for. */
export function connectorRoute(a: ConnectorEnd, b: ConnectorEnd, route: BoardRoute = DEFAULT_ROUTE, obstacles: PxRect[] = []): ConnectorRoute {
  const A = resolveEnd(a, ref(b))
  const B = resolveEnd(b, ref(a))
  const p0 = A.p
  const p1 = B.p
  // A free end has no side; it takes the dominant axis toward the other end.
  const dominant: Side = Math.abs(p1.x - p0.x) >= Math.abs(p1.y - p0.y)
    ? (p1.x >= p0.x ? 'r' : 'l')
    : (p1.y >= p0.y ? 'b' : 't')
  const sa = A.side ?? dominant
  const sb = B.side ?? opposite[dominant]

  if (route === 'curve') {
    const k = Math.max(30, Math.hypot(p1.x - p0.x, p1.y - p0.y) * 0.4)
    const c1 = { x: p0.x + NORMAL[sa].x * k, y: p0.y + NORMAL[sa].y * k }
    const c2 = { x: p1.x + NORMAL[sb].x * k, y: p1.y + NORMAL[sb].y * k }
    const pts = [p0, c1, c2, p1]
    return {
      pts,
      d: pathData(route, pts),
      // Cubic Bézier at t = 0.5.
      mid: {
        x: 0.125 * p0.x + 0.375 * c1.x + 0.375 * c2.x + 0.125 * p1.x,
        y: 0.125 * p0.y + 0.375 * c1.y + 0.375 * c2.y + 0.125 * p1.y
      }
    }
  }

  if (route === 'elbow') {
    const pts = avoidingElbow(p0, sa, A.rect, p1, sb, B.rect, obstacles)
    return { pts, d: pathData(route, pts), mid: along(pts, 0.5) }
  }
  const pts = [p0, p1]
  return { pts, d: pathData(route, pts), mid: along(pts, 0.5) }
}

/** The same route drawn `dx`/`dy` px over (to draw it inside its own box). */
export function shiftRoute(r: ConnectorRoute, route: BoardRoute, dx: number, dy: number): ConnectorRoute {
  const pts = r.pts.map((p) => ({ x: p.x + dx, y: p.y + dy }))
  return { pts, d: pathData(route, pts), mid: { x: r.mid.x + dx, y: r.mid.y + dy } }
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

/** A box a connector can reach. Board elements carry their `kind`; widgets and groups don't. */
export interface FracBox { fx: number; fy: number; fw: number; fh: number; kind?: string }

/** Both ends of a bound connector in px, or null when it isn't bound (no from/to) or
 *  one of its boxes is gone — the caller then falls back to the stored box. */
export function connectorEnds(
  el: Pick<BoardElement, 'from' | 'to'>,
  boxes: ReadonlyMap<string, FracBox>,
  size: { w: number; h: number },
  ports?: ConnectorPorts
): [ConnectorEnd, ConnectorEnd] | null {
  if (!el.from || !el.to || !size.w || !size.h) return null
  const end = (e: BoardEndpoint, port: number | undefined): ConnectorEnd | null => {
    const id = endpointId(e)
    if (id) {
      const b = boxes.get(id)
      if (!b) return null
      return { rect: { x: b.fx * size.w, y: b.fy * size.h, w: b.fw * size.w, h: b.fh * size.h }, side: 'side' in e ? e.side : undefined, ...(port ? { port } : {}) }
    }
    const p = e as { x: number; y: number }
    return { pt: { x: p.x * size.w, y: p.y * size.h } }
  }
  const a = end(el.from, ports?.from)
  const b = end(el.to, ports?.to)
  return a && b ? [a, b] : null
}

/** Where along their sides a connector's two ends attach (see connectorPorts). */
export interface ConnectorPorts { from?: number; to?: number }
/** How much of a side shared ends spread over. */
const PORT_SPREAD = 0.7

/**
 * Spread the ends that share a side of a box along it, in the order of where their
 * other ends are — so five arrows into one box fan out instead of piling onto its
 * midpoint (and running on top of each other from there). By connector id.
 */
export function connectorPorts(
  els: readonly Pick<BoardElement, 'id' | 'from' | 'to'>[],
  boxes: ReadonlyMap<string, FracBox>,
  size: { w: number; h: number }
): Map<string, ConnectorPorts> {
  const groups = new Map<string, Array<{ id: string; which: 'from' | 'to'; along: number }>>()
  for (const el of els) {
    const ends = connectorEnds(el, boxes, size)
    if (!ends) continue
    ends.forEach((end, i) => {
      if (!('rect' in end)) return
      const other = ref(ends[1 - i]!)
      const side = endSide(end, other)
      const key = `${endpointId(i ? el.to : el.from)}:${side}`
      const list = groups.get(key) ?? []
      list.push({ id: el.id, which: i ? 'to' : 'from', along: side === 't' || side === 'b' ? other.x : other.y })
      groups.set(key, list)
    })
  }
  const out = new Map<string, ConnectorPorts>()
  for (const list of groups.values()) {
    if (list.length < 2) continue
    list.sort((a, b) => a.along - b.along)
    list.forEach((e, k) => {
      const p = out.get(e.id) ?? {}
      p[e.which] = ((k + 1) / (list.length + 1) - 0.5) * PORT_SPREAD * 2
      out.set(e.id, p)
    })
  }
  return out
}

/** Kinds an arrow runs over rather than round: other connectors, frames (they hold
 *  things) and free text (often the arrow's own caption). */
const SEE_THROUGH = new Set(['line', 'arrow', 'frame', 'text'])

/** The boxes (px) a bound connector should go round: everything solid on the board but
 *  its own two boxes and whatever overlaps them (a container of an end). */
export function connectorObstacles(
  el: Pick<BoardElement, 'from' | 'to'> & { id?: string },
  ends: [ConnectorEnd, ConnectorEnd],
  boxes: ReadonlyMap<string, FracBox>,
  size: { w: number; h: number }
): PxRect[] {
  const skip = new Set([el.id, el.from && endpointId(el.from), el.to && endpointId(el.to)])
  const endRects = ends.flatMap((e) => ('rect' in e ? [e.rect] : []))
  const out: PxRect[] = []
  for (const [id, b] of boxes) {
    if (skip.has(id) || (b.kind && SEE_THROUGH.has(b.kind)) || !(b.fw > 0 && b.fh > 0)) continue
    const r = { x: b.fx * size.w, y: b.fy * size.h, w: b.fw * size.w, h: b.fh * size.h }
    if (!endRects.some((e) => overlaps(e, r))) out.push(r)
  }
  return out
}

/** A bound connector's route in px between its boxes, round whatever is in the way —
 *  or null when it isn't bound or an end's box is gone. */
export function routeConnector(
  el: Pick<BoardElement, 'from' | 'to' | 'route'> & { id?: string },
  boxes: ReadonlyMap<string, FracBox>,
  size: { w: number; h: number },
  ports?: ConnectorPorts
): ConnectorRoute | null {
  const ends = connectorEnds(el, boxes, size, ports)
  if (!ends) return null
  const route = el.route ?? DEFAULT_ROUTE
  return connectorRoute(ends[0], ends[1], route, route === 'elbow' ? connectorObstacles(el, ends, boxes, size) : [])
}

/** Stroke room around a connector's path, so its head and a fat stroke aren't clipped. */
export const connectorPad = (thickness = 2) => Math.max(12, thickness * 4)

/**
 * The box a bound connector occupies, in fractions, plus the legacy `dir`/`reverse` an
 * older client (which draws a straight line corner to corner) needs to point it the
 * right way. Stored on the element so every reader of fx…fh sees where it really is.
 */
export function connectorCache(
  el: Pick<BoardElement, 'from' | 'to' | 'route' | 'thickness' | 'content'> & { id?: string },
  boxes: ReadonlyMap<string, FracBox>,
  size: { w: number; h: number },
  ports?: ConnectorPorts
): (FracBox & { dir: BoardElementDir; reverse: boolean }) | null {
  const r = routeConnector(el, boxes, size, ports)
  if (!r) return null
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
    fx,
    fy: b.y / size.h,
    fw,
    fh: b.h / size.h,
    dir,
    reverse: dir === 'v' ? p1.y < p0.y : p1.x < p0.x
  }
}
