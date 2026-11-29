// Pure planner for the `arrange_canvas` tool: "put these three notes in a row", "align
// the charts to the left", "make that one bigger". It works on plain rectangles (canvas
// fractions 0..1), so the SAME code runs in the browser (reactive Dashboard) and on the
// server (layout blob, inside one compare-and-set transaction) and both land on the
// same geometry. No DOM, no stores.
//
// Unlike arrange_widgets (which re-tiles the whole screen gaplessly) this moves exactly
// the boxes it is told to and leaves everything else where the user put it.

export type BoxKind = 'widget' | 'element' | 'group'

export interface ArrangeBox {
  id: string
  kind: BoxKind
  fx: number
  fy: number
  fw: number
  fh: number
  locked?: boolean
}

export interface BoxMove {
  id: string
  kind: BoxKind
  fx: number
  fy: number
  fw: number
  fh: number
}

export interface ArrangePlan {
  moves: BoxMove[]
  summary: string
  warnings: string[]
}

export const ARRANGE_OPS = ['set', 'align', 'distribute', 'row', 'column', 'grid', 'swap', 'scale', 'shift'] as const
export type ArrangeOp = (typeof ARRANGE_OPS)[number]
export const ALIGN_EDGES = ['left', 'right', 'top', 'bottom', 'center_x', 'center_y'] as const
export const MAX_ARRANGE_BOXES = 80

/** Smallest a box may become, as a fraction of the canvas. */
const MIN_W = 0.04
const MIN_H = 0.04
const EPS = 1e-4

interface Rect { fx: number, fy: number, fw: number, fh: number }

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi)
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** The model sometimes sends percentages: anything above 1 is read as a percent. */
function frac(v: unknown): number | undefined {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v
  if (!finite(n)) return undefined
  return Math.abs(n) > 1 ? n / 100 : n
}

function fit(r: Rect): Rect {
  const fw = clamp(r.fw, MIN_W, 1)
  const fh = clamp(r.fh, MIN_H, 1)
  return { fw, fh, fx: clamp(r.fx, 0, 1 - fw), fy: clamp(r.fy, 0, 1 - fh) }
}

function bbox(rs: Rect[]): Rect {
  const x1 = Math.min(...rs.map((r) => r.fx))
  const y1 = Math.min(...rs.map((r) => r.fy))
  const x2 = Math.max(...rs.map((r) => r.fx + r.fw))
  const y2 = Math.max(...rs.map((r) => r.fy + r.fh))
  return { fx: x1, fy: y1, fw: x2 - x1, fh: y2 - y1 }
}

function readRegion(v: unknown): Rect | undefined {
  if (!isObj(v)) return undefined
  const x = frac(v.x), y = frac(v.y), w = frac(v.w), h = frac(v.h)
  if (x === undefined || y === undefined || w === undefined || h === undefined || w <= 0 || h <= 0) return undefined
  return fit({ fx: x, fy: y, fw: w, fh: h })
}

/** Reading order: top to bottom in rough rows, then left to right. */
function readingOrder<T extends Rect>(rs: T[]): T[] {
  const band = 0.08
  return [...rs].sort((a, b) => (Math.abs(a.fy - b.fy) < band ? a.fx - b.fx : a.fy - b.fy))
}

/** The boxes `ids` names. "all" / "widgets" / "elements" select by kind; unknown ids warn. */
function select(boxes: ArrangeBox[], raw: unknown, warn: (m: string) => void): ArrangeBox[] {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : []
  const out: ArrangeBox[] = []
  const seen = new Set<string>()
  const take = (b: ArrangeBox) => { if (!seen.has(b.id)) { seen.add(b.id); out.push(b) } }
  for (const entry of list) {
    if (typeof entry !== 'string') continue
    // "all" is the screen's boxes — widgets and groups. Board elements are a board's
    // own layout (a diagram re-gridded is a diagram destroyed): only by name or "elements".
    if (entry === 'all') boxes.filter((b) => b.kind !== 'element').forEach(take)
    else if (entry === 'widgets') boxes.filter((b) => b.kind === 'widget').forEach(take)
    else if (entry === 'elements') boxes.filter((b) => b.kind === 'element').forEach(take)
    else {
      const b = boxes.find((x) => x.id === entry)
      if (b) take(b)
      else warn(`No box "${entry}" on this screen (ids come from app_state, list_widgets or canvas_elements list).`)
    }
  }
  return out
}

export function planArrange(boxes: ArrangeBox[], input: Record<string, unknown>): ArrangePlan {
  const warnings: string[] = []
  const warn = (m: string) => warnings.push(m)
  const op = input.op as ArrangeOp
  if (!ARRANGE_OPS.includes(op)) {
    return { moves: [], summary: '', warnings: [`arrange_canvas needs op: ${ARRANGE_OPS.join(', ')}.`] }
  }

  const next = new Map<string, Rect>()
  const frozen = new Set(boxes.filter((b) => b.locked).map((b) => b.id))
  // Widgets tile the screen they're on; board elements live on the whole (scrolling,
  // zoomable) board, so they are only kept right/below the origin.
  const touch = (b: ArrangeBox, r: Rect) => {
    if (frozen.has(b.id)) return
    next.set(b.id, b.kind === 'element'
      ? { fw: Math.max(MIN_W, r.fw), fh: Math.max(MIN_H, r.fh), fx: Math.max(0, r.fx), fy: Math.max(0, r.fy) }
      : fit(r))
  }
  const unlocked = (sel: ArrangeBox[]) => {
    const skipped = sel.filter((b) => frozen.has(b.id))
    if (skipped.length) warn(`${skipped.length} locked box(es) left alone.`)
    return sel.filter((b) => !frozen.has(b.id))
  }

  if (op === 'set') {
    const items = Array.isArray(input.items) ? input.items.slice(0, MAX_ARRANGE_BOXES) : []
    if (!items.length) warn('set needs items: [{id, x?, y?, w?, h?}].')
    for (const it of items) {
      if (!isObj(it) || typeof it.id !== 'string') continue
      const b = boxes.find((x) => x.id === it.id)
      if (!b) { warn(`No box "${String(it.id)}" on this screen.`); continue }
      if (frozen.has(b.id)) { warn(`"${b.id}" is locked.`); continue }
      touch(b, {
        fx: frac(it.x) ?? b.fx,
        fy: frac(it.y) ?? b.fy,
        fw: frac(it.w) ?? b.fw,
        fh: frac(it.h) ?? b.fh
      })
    }
  } else if (op === 'swap') {
    const sel = select(boxes, input.ids, warn)
    if (sel.length !== 2) warn('swap needs exactly two ids.')
    else {
      const [a, b] = sel as [ArrangeBox, ArrangeBox]
      if (frozen.has(a.id) || frozen.has(b.id)) warn('A locked box cannot be swapped.')
      else {
        // Each takes the other's place; sizes follow the slot so neither overflows it.
        next.set(a.id, fit({ ...b }))
        next.set(b.id, fit({ ...a }))
      }
    }
  } else {
    const picked = select(boxes, input.ids, warn).slice(0, MAX_ARRANGE_BOXES)
    const sel = unlocked(picked)
    if (!picked.length) warn(`${op} needs ids: the boxes to arrange.`)
    // A locked box still anchors an alignment/distribution: it just doesn't move.
    else if (sel.length) planGroupOp(op, sel, input, touch, warn, bbox(picked))
  }

  const moves: BoxMove[] = []
  for (const b of boxes) {
    const r = next.get(b.id)
    if (!r) continue
    if ([r.fx - b.fx, r.fy - b.fy, r.fw - b.fw, r.fh - b.fh].every((d) => Math.abs(d) < EPS)) continue
    moves.push({ id: b.id, kind: b.kind, ...r })
  }

  // Widgets and groups are collision-free by design; tell the model when its move broke that.
  const moved = new Map(moves.map((m) => [m.id, m]))
  const solid = boxes.filter((b) => b.kind !== 'element').map((b) => moved.get(b.id) ?? b)
  const clash = new Set<string>()
  for (const m of moves) {
    if (m.kind === 'element') continue
    for (const o of solid) {
      if (o.id === m.id) continue
      if (m.fx < o.fx + o.fw - EPS && m.fx + m.fw > o.fx + EPS && m.fy < o.fy + o.fh - EPS && m.fy + m.fh > o.fy + EPS) clash.add(m.id)
    }
  }
  if (clash.size) warn(`${[...clash].slice(0, 4).join(', ')} now overlap${clash.size === 1 ? 's' : ''} another widget — pick another spot, or manage_screen op "tidy" to re-compose.`)

  const f = (n: number) => n.toFixed(2)
  const shown = moves.slice(0, 8).map((m) => `${m.id} → (${f(m.fx)},${f(m.fy)}) ${f(m.fw)}×${f(m.fh)}`)
  const summary = moves.length
    ? `Moved ${moves.length} box(es): ${shown.join('; ')}${moves.length > 8 ? `; … ${moves.length - 8} more` : ''}.`
    : 'Nothing moved (already there).'
  return { moves, summary, warnings }
}

function planGroupOp(
  op: ArrangeOp,
  sel: ArrangeBox[],
  input: Record<string, unknown>,
  touch: (b: ArrangeBox, r: Rect) => void,
  warn: (m: string) => void,
  box: Rect
): void {
  switch (op) {
    case 'align': {
      const edge = input.edge as (typeof ALIGN_EDGES)[number]
      if (!ALIGN_EDGES.includes(edge)) { warn(`align needs edge: ${ALIGN_EDGES.join(', ')}.`); return }
      for (const b of sel) {
        const r: Rect = { ...b }
        if (edge === 'left') r.fx = box.fx
        else if (edge === 'right') r.fx = box.fx + box.fw - b.fw
        else if (edge === 'top') r.fy = box.fy
        else if (edge === 'bottom') r.fy = box.fy + box.fh - b.fh
        else if (edge === 'center_x') r.fx = box.fx + (box.fw - b.fw) / 2
        else r.fy = box.fy + (box.fh - b.fh) / 2
        touch(b, r)
      }
      return
    }
    case 'distribute': {
      const axis = input.axis === 'y' || input.axis === 'vertical' ? 'y' : 'x'
      if (sel.length < 3) { warn('distribute needs at least 3 boxes.'); return }
      const ordered = [...sel].sort((a, b) => (axis === 'x' ? a.fx - b.fx : a.fy - b.fy))
      const total = ordered.reduce((s, b) => s + (axis === 'x' ? b.fw : b.fh), 0)
      const span = axis === 'x' ? box.fw : box.fh
      const gap = (span - total) / (ordered.length - 1)
      if (gap < 0) warn('The boxes are wider than the space they span; they will touch.')
      let cursor = axis === 'x' ? box.fx : box.fy
      for (const b of ordered) {
        touch(b, axis === 'x' ? { ...b, fx: cursor } : { ...b, fy: cursor })
        cursor += (axis === 'x' ? b.fw : b.fh) + Math.max(gap, 0)
      }
      return
    }
    case 'row':
    case 'column': {
      const region = readRegion(input.region) ?? box
      const gap = clamp(frac(input.gap) ?? 0.015, 0, 0.2)
      const horizontal = op === 'row'
      // Given order wins when the model listed ids; "all"/kinds read in reading order.
      const ordered = Array.isArray(input.ids) && input.ids.every((i) => i !== 'all' && i !== 'widgets' && i !== 'elements') ? sel : readingOrder(sel)
      const main = (b: Rect) => (horizontal ? b.fw : b.fh)
      const space = (horizontal ? region.fw : region.fh) - gap * (ordered.length - 1)
      const need = ordered.reduce((s, b) => s + main(b), 0)
      // Shrink everything together when the row would overflow; never grow past the original.
      const k = need > space ? Math.max(space, 0.01) / need : 1
      let cursor = horizontal ? region.fx : region.fy
      for (const b of ordered) {
        const fw = horizontal ? b.fw * k : Math.min(b.fw, region.fw)
        const fh = horizontal ? Math.min(b.fh, region.fh) : b.fh * k
        touch(b, horizontal
          ? { fx: cursor, fy: region.fy + (region.fh - fh) / 2, fw, fh }
          : { fx: region.fx + (region.fw - fw) / 2, fy: cursor, fw, fh })
        cursor += (horizontal ? fw : fh) + gap
      }
      return
    }
    case 'grid': {
      const region = readRegion(input.region) ?? box
      const gap = clamp(frac(input.gap) ?? 0.015, 0, 0.2)
      const ordered = readingOrder(sel)
      const n = ordered.length
      const cols = clamp(Math.round(finite(input.cols) ? input.cols : Math.ceil(Math.sqrt(n))), 1, n)
      const rows = Math.ceil(n / cols)
      const cw = (region.fw - gap * (cols - 1)) / cols
      const ch = (region.fh - gap * (rows - 1)) / rows
      const resize = input.resize !== false
      ordered.forEach((b, i) => {
        const c = i % cols
        const r = Math.floor(i / cols)
        const cx = region.fx + c * (cw + gap)
        const cy = region.fy + r * (ch + gap)
        if (resize) touch(b, { fx: cx, fy: cy, fw: cw, fh: ch })
        else {
          const fw = Math.min(b.fw, cw)
          const fh = Math.min(b.fh, ch)
          touch(b, { fx: cx + (cw - fw) / 2, fy: cy + (ch - fh) / 2, fw, fh })
        }
      })
      return
    }
    case 'scale': {
      const factor = finite(input.factor) ? clamp(input.factor, 0.2, 4) : undefined
      if (!factor) { warn('scale needs a factor like 1.5 (bigger) or 0.7 (smaller).'); return }
      for (const b of sel) {
        const fw = b.fw * factor
        const fh = b.fh * factor
        touch(b, { fx: b.fx + (b.fw - fw) / 2, fy: b.fy + (b.fh - fh) / 2, fw, fh })
      }
      return
    }
    case 'shift': {
      const dx = frac(input.dx) ?? 0
      const dy = frac(input.dy) ?? 0
      if (!dx && !dy) { warn('shift needs dx and/or dy (fractions of the canvas; +x right, +y down).'); return }
      for (const b of sel) touch(b, { ...b, fx: b.fx + dx, fy: b.fy + dy })
      return
    }
  }
}

// ───────────────────────── reading and writing a screen ─────────────────────────

/** The parts of a Dashboard (or the server's copy of one) the planner needs. */
export interface ScreenLike {
  widgets: Array<{ id: string, fx: number, fy: number, fw: number, fh: number, locked?: boolean, groupId?: string, floating?: boolean, hidden?: boolean }>
  groups?: Array<{ id: string, fx: number, fy: number, fw: number, fh: number, locked?: boolean }>
  boardElements?: Array<{ id: string, fx: number, fy: number, fw: number, fh: number, locked?: boolean, from?: unknown, to?: unknown }>
}

/** Every free box on a screen. Group members live in their group's space, windows are
 *  outside the tiling, hidden widgets aren't on the canvas: none of them are arranged. */
export function screenBoxes(s: ScreenLike): ArrangeBox[] {
  const pick = (kind: BoxKind) => (b: { id: string, fx: number, fy: number, fw: number, fh: number, locked?: boolean }): ArrangeBox =>
    ({ id: b.id, kind, fx: b.fx, fy: b.fy, fw: b.fw, fh: b.fh, ...(b.locked ? { locked: true } : {}) })
  return [
    ...s.widgets.filter((w) => !w.groupId && !w.floating && !w.hidden).map(pick('widget')),
    ...(s.groups ?? []).map(pick('group')),
    // A bound connector is drawn between its boxes; it has no place of its own to move.
    ...(s.boardElements ?? []).filter((e) => !(e.from && e.to)).map(pick('element'))
  ]
}

/** Write a plan's moves onto the screen (mutates). Returns the ids actually written. */
export function applyMoves(s: ScreenLike, moves: BoxMove[]): string[] {
  const written: string[] = []
  for (const m of moves) {
    const target = m.kind === 'widget' ? s.widgets.find((w) => w.id === m.id)
      : m.kind === 'group' ? s.groups?.find((g) => g.id === m.id)
        : s.boardElements?.find((e) => e.id === m.id)
    if (!target || target.locked) continue
    target.fx = m.fx
    target.fy = m.fy
    target.fw = m.fw
    target.fh = m.fh
    written.push(m.id)
  }
  return written
}
