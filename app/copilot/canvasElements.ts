// Pure planner for the `canvas_elements` tool: turns the model's batch of ops into
// concrete board-element adds / updates / removes. No DOM, no stores, no ids minted —
// the host applies the plan in ONE undo step (useDashboards.applyBoardPlan in the
// browser, copilotLayoutOps.applyLayoutBoardOps in one transaction on the server).

import {
  BOARD_ELEMENT_DIRS, BOARD_ELEMENT_KINDS, BOARD_ELEMENT_SIZES, BOARD_HEADS, BOARD_ROUTES, BOARD_SIDES,
  boardElementDefaults, isBoardLinearKind, isBoardMediaKind, isBoardRotatableKind, isBoardShapeKind, normalizeRotation, parseNoteMedia, parseStrokePoints, safeLinkHref,
  type BoardElement, type BoardElementDir, type BoardElementKind, type BoardEndpoint, type BoardHead, type BoardRoute, type BoardSide
} from '~/utils/dashboard/boardElement'
import { connectorCache, type FracBox } from '~/utils/dashboard/connectorPath'
import { DIAGRAM_LAYOUTS, layoutDiagram, MAX_DIAGRAM_NODES, type DiagramEdge, type DiagramLayout, type DiagramNode, type Region } from '~/copilot/diagramLayout'
import { expandTemplate } from '~/copilot/boardTemplates'

export const MAX_ELEMENT_OPS = 60
/** Ops a template may expand into, on top of the batch's own. */
const MAX_TEMPLATE_OPS = 160
const MAX_CONTENT = 2000
/** Docs, diagrams and checklists carry real writing. */
const MAX_LONG_CONTENT = 20000
const LONG_KINDS: readonly BoardElementKind[] = ['doc', 'mermaid', 'checklist']
const MIN_FRAC = 0.02
// The canvas scrolls (and zooms out) well past one viewport, and a board reaching left
// of / above the origin is moved back onto it as a whole when the plan is applied
// (normalizeBoardOrigin) — so "left of X" is a fine place. Geometry is only kept inside
// a sanity bound that stops a runaway number from making an unreachable box.
const MAX_POS = 50
const MAX_SIZE = 20
/** Breathing room between what's on the board and something new placed beside it. */
const FREE_GAP = 0.08

export type ElementDraft = Omit<BoardElement, 'id'>
export interface PlannedAdd { ref?: string, element: ElementDraft }
export type ElementPatch = Partial<Omit<BoardElement, 'id' | 'kind'>>
export interface ElementsPlan {
  adds: PlannedAdd[]
  updates: Array<{ id: string, patch: ElementPatch }>
  removes: string[]
  warnings: string[]
  /** op:"focus" asked to show the user: existing ids and refs added in the batch
   *  (`added` = everything this batch added; `all` = the whole board). */
  focus?: { ids: string[], refs: string[], added: boolean, all: boolean }
  /** op:"present" walks the user through these frames (existing ids and refs added in
   *  the batch, in order) — every frame on the board when both are empty. */
  present?: { ids: string[], refs: string[] }
  /** op:"list" paging. */
  list?: { offset: number, limit: number }
}

interface Rect { fx: number, fy: number, fw: number, fh: number, kind?: string }

const clampPos = (n: number) => Math.min(MAX_POS, Math.max(-MAX_POS, n))
const clampSize = (n: number) => Math.min(MAX_SIZE, Math.max(MIN_FRAC, n))
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

function colorOf(v: unknown): string | undefined {
  if (v === '') return ''
  return typeof v === 'string' && /^#[0-9a-f]{3,8}$/i.test(v.trim()) ? v.trim() : undefined
}

/** Fields shared by add and update, validated one by one. Anything off is dropped
 *  (with a warning) rather than failing the whole batch. `endpoint` turns the model's
 *  from/to (an id, a ref or a point) into a stored endpoint. */
function readFields(
  raw: Record<string, unknown>,
  kind: BoardElementKind | undefined,
  warn: (m: string) => void,
  endpoint?: (v: unknown, side: unknown) => BoardEndpoint | undefined
): ElementPatch {
  const out: ElementPatch = {}
  if (typeof raw.content === 'string') out.content = raw.content.slice(0, kind && LONG_KINDS.includes(kind) ? MAX_LONG_CONTENT : MAX_CONTENT)
  if ('color' in raw) {
    const c = colorOf(raw.color)
    if (c === undefined) warn(`Ignored color ${JSON.stringify(raw.color)} (use #rrggbb).`)
    else out.color = c
  }
  if (finite(raw.fontSize)) out.fontSize = Math.min(48, Math.max(10, Math.round(raw.fontSize)))
  if (finite(raw.thickness)) out.thickness = Math.min(12, Math.max(1, Math.round(raw.thickness)))
  if (typeof raw.filled === 'boolean') out.filled = raw.filled
  if (typeof raw.above === 'boolean') out.above = raw.above
  if (typeof raw.reverse === 'boolean') out.reverse = raw.reverse
  if (BOARD_ELEMENT_DIRS.includes(raw.dir as BoardElementDir)) out.dir = raw.dir as BoardElementDir
  if (BOARD_ROUTES.includes(raw.route as BoardRoute)) out.route = raw.route as BoardRoute
  if (BOARD_HEADS.includes(raw.head as BoardHead)) out.head = raw.head as BoardHead
  if (finite(raw.rotation)) {
    if (kind && !isBoardRotatableKind(kind)) warn('rotation does not apply to lines, arrows or frames.')
    // 0 clears it (an update straightening an element).
    else out.rotation = normalizeRotation(raw.rotation)
  }
  if (raw.points !== undefined && kind === 'draw') {
    const p = parseStrokePoints(raw.points)
    if (p) out.points = p
    else warn('Ignored points: a flat [x,y, x,y, …] list of fractions (0..1) of the box.')
  }
  if (typeof raw.src === 'string') {
    if (kind === 'link') {
      if (safeLinkHref(raw.src)) out.src = raw.src.trim()
      else warn('Ignored link src: needs an http(s) URL.')
    } else if (/^https:\/\//i.test(raw.src) && raw.src.length <= 2048) out.src = raw.src
    else warn('Ignored src: only https URLs are accepted.')
  }
  if ('media' in raw && raw.media != null) {
    const m = parseNoteMedia(raw.media)
    if (kind && kind !== 'note') warn('media only applies to notes; use kind image/video with src instead.')
    else if (!m) warn('Ignored media: needs {kind:"image"|"video", src:"https://…"}.')
    else out.media = m
  }
  if (endpoint && (raw.from !== undefined || raw.to !== undefined)) {
    if (kind && !isBoardLinearKind(kind)) warn('from/to only apply to lines and arrows.')
    else {
      const from = endpoint(raw.from, raw.fromSide)
      const to = endpoint(raw.to, raw.toSide)
      if (from && to) { out.from = from; out.to = to }
      else warn(`Ignored from/to ("${String(raw.from)}" → "${String(raw.to)}"): each is an element/widget id, a ref, or {x,y}.`)
    }
  }
  return out
}

function readGeom(raw: Record<string, unknown>): Partial<Rect> {
  const g: Partial<Rect> = {}
  if (finite(raw.x)) g.fx = clampPos(raw.x)
  if (finite(raw.y)) g.fy = clampPos(raw.y)
  if (finite(raw.w)) g.fw = clampSize(raw.w)
  if (finite(raw.h)) g.fh = clampSize(raw.h)
  return g
}

/** Kinds a box may sit on top of without it being a mess: frames hold things, lines run
 *  over, free text and pen strokes annotate. Everything else is a solid box. */
const OVERLAY_KINDS = new Set(['frame', 'line', 'arrow', 'text', 'draw'])
const isSolid = (kind: string | undefined) => !kind || !OVERLAY_KINDS.has(kind)
/** Room kept between a nudged box and its neighbours. */
const NUDGE_GAP = 0.015
const NUDGE_STEP = 0.02
const NUDGE_RINGS = 40

const overlap = (a: Rect, b: Rect, gap = 0) =>
  a.fx < b.fx + b.fw + gap && b.fx < a.fx + a.fw + gap && a.fy < b.fy + b.fh + gap && b.fy < a.fy + a.fh + gap

/**
 * The nearest spot to `r` (same size) that doesn't touch any of `taken`, searched ring
 * by ring around it; `r` itself when it's already clear. Stays off negative space
 * unless it started there.
 */
export function nearestClearSpot<T extends Rect>(r: T, taken: readonly Rect[]): T {
  // Only a real overlap moves it (a layout's own tight spacing is left alone); where it
  // goes, it keeps a little room.
  if (!taken.some((t) => overlap(r, t))) return r
  const clear = (q: Rect) => !taken.some((t) => overlap(q, t, NUDGE_GAP))
  for (let k = 1; k <= NUDGE_RINGS; k++) {
    let best: T | null = null
    let bestD = Infinity
    for (let i = -k; i <= k; i++) {
      for (let j = -k; j <= k; j++) {
        if (Math.max(Math.abs(i), Math.abs(j)) !== k) continue
        const q = { ...r, fx: r.fx + i * NUDGE_STEP, fy: r.fy + j * NUDGE_STEP }
        if ((q.fx < 0 && r.fx >= 0) || (q.fy < 0 && r.fy >= 0)) continue
        const dist = Math.hypot(i, j)
        if (dist < bestD && clear(q)) { best = q; bestD = dist }
      }
    }
    if (best) return best
  }
  return r
}

/** Solid boxes that sit on one another (more than a sliver), as id pairs — what makes a
 *  board unreadable. Frames, lines, text and strokes may overlap anything. */
export function overlappingElements(els: readonly BoardElement[]): Array<[string, string]> {
  const solid = els.filter((e) => isSolid(e.kind) && !(e.from && e.to))
  const out: Array<[string, string]> = []
  for (let i = 0; i < solid.length; i++) {
    for (let j = i + 1; j < solid.length; j++) {
      const a = solid[i]!, b = solid[j]!
      const w = Math.min(a.fx + a.fw, b.fx + b.fw) - Math.max(a.fx, b.fx)
      const h = Math.min(a.fy + a.fh, b.fy + b.fh) - Math.max(a.fy, b.fy)
      if (w > 0 && h > 0 && w * h > 0.1 * Math.min(a.fw * a.fh, b.fw * b.fh)) out.push([a.id, b.id])
    }
  }
  return out
}

/** Keep a box inside the sanity bounds once its size is known. Past one viewport, or
 *  left of the origin, is fine — the board grows to it. */
function fit(r: Rect): Omit<Rect, 'kind'> {
  return { fw: clampSize(r.fw), fh: clampSize(r.fh), fx: clampPos(r.fx), fy: clampPos(r.fy) }
}

/**
 * Where a connector from `a` to `b` runs, and how the line box must be oriented so the
 * arrowhead lands on `b`. Edge midpoints on the facing sides; the dominant axis decides.
 * Kept for the legacy box (and old clients): a bound connector is re-routed live.
 */
export function connectGeometry(a: Rect, b: Rect): Rect & { dir: BoardElementDir, reverse: boolean } {
  const ac = { x: a.fx + a.fw / 2, y: a.fy + a.fh / 2 }
  const bc = { x: b.fx + b.fw / 2, y: b.fy + b.fh / 2 }
  const dx = bc.x - ac.x
  const dy = bc.y - ac.y
  let sx: number, sy: number, ex: number, ey: number
  if (Math.abs(dx) >= Math.abs(dy)) {
    sx = dx >= 0 ? a.fx + a.fw : a.fx
    ex = dx >= 0 ? b.fx : b.fx + b.fw
    sy = ac.y
    ey = bc.y
  } else {
    sy = dy >= 0 ? a.fy + a.fh : a.fy
    ey = dy >= 0 ? b.fy : b.fy + b.fh
    sx = ac.x
    ex = bc.x
  }
  const w = Math.abs(ex - sx)
  const h = Math.abs(ey - sy)
  const nearly = 0.012
  let dir: BoardElementDir
  if (w < nearly) dir = 'v'
  else if (h < nearly) dir = 'h'
  else dir = (ex > sx) === (ey > sy) ? 'dd' : 'du'
  // Natural direction: h/dd/du run left→right, v runs top→bottom.
  const reverse = dir === 'v' ? ey < sy : ex < sx
  const box = fit({
    fx: Math.min(sx, ex) - (w < MIN_FRAC ? MIN_FRAC / 2 : 0),
    fy: Math.min(sy, ey) - (h < MIN_FRAC ? MIN_FRAC / 2 : 0),
    fw: Math.max(w, MIN_FRAC),
    fh: Math.max(h, MIN_FRAC)
  })
  return { ...box, dir, reverse }
}

/** A label sits in the middle of its connector and wraps inside the box. A straight vertical
 *  arrow is only ~2% wide, which wrapped "ok" into one letter per line; give the box room
 *  (the line itself is drawn down the middle, so widening is invisible). */
export function widenForLabel<T extends Rect>(r: T, label: string | undefined): T {
  if (!label) return r
  const want = Math.min(0.2, Math.max(0.08, label.length * 0.012))
  if (r.fw >= want) return r
  const fw = want
  return { ...r, fw, fx: r.fx + r.fw / 2 - fw / 2 }
}

/** The kind a diagram node asks for: any shape, a note or text; else a rectangle. */
function nodeKind(shape: unknown): BoardElementKind {
  return typeof shape === 'string' && (isBoardShapeKind(shape) || shape === 'note' || shape === 'text') ? shape as BoardElementKind : 'rect'
}

/**
 * Plan a batch. `existing` = the screen's current elements; `canvas` = viewport pixels,
 * used for default footprints and connector routing; `others` = the screen's widgets and
 * groups — connectors can bind to them, and new things are placed clear of them.
 */
export function planElementOps(
  rawOps: unknown,
  existing: BoardElement[],
  canvas: { w: number, h: number } = { w: 1280, h: 720 },
  others: ReadonlyArray<{ id: string } & Rect> = []
): ElementsPlan {
  const plan: ElementsPlan = { adds: [], updates: [], removes: [], warnings: [] }
  const warn = (m: string) => plan.warnings.push(m)
  if (!Array.isArray(rawOps) || !rawOps.length) {
    warn('ops must be a non-empty array.')
    return plan
  }
  if (rawOps.length > MAX_ELEMENT_OPS) warn(`Only the first ${MAX_ELEMENT_OPS} ops were applied.`)

  const byId = new Map(existing.map((e) => [e.id, e]))
  // Every box a connector can reach, by id and by `ref:<ref>` for this batch's adds.
  const rects = new Map<string, Rect>([...others.map((o) => [o.id, o] as const), ...existing.map((e) => [e.id, e] as const)])
  const removed = new Set<string>()
  let cascade = 0

  /** Top-left of empty space: right of everything on the board (and of what this batch
   *  already placed), level with the top. The board grows to it; `focus` shows it. */
  const freeOrigin = (): { x: number, y: number } => {
    let right = 0
    for (const [key, r] of rects) if (!removed.has(key)) right = Math.max(right, r.fx + r.fw)
    return right > 0 ? { x: Math.min(MAX_POS, right + FREE_GAP), y: 0.08 } : { x: 0.05, y: 0.08 }
  }

  let nudged = 0
  const addDraft = (kind: BoardElementKind, ref: string | undefined, geom: Partial<Rect>, fields: ElementPatch, allowOverlap = false) => {
    const size = BOARD_ELEMENT_SIZES[kind] ?? BOARD_ELEMENT_SIZES.rect
    const fw = geom.fw ?? size.w / canvas.w
    const fh = geom.fh ?? size.h / canvas.h
    // No position: cascade from the middle so a batch doesn't stack on one spot.
    const step = cascade++ * 0.03
    let rect = fit({ fw, fh, fx: geom.fx ?? 0.5 - fw / 2 + step, fy: geom.fy ?? 0.5 - fh / 2 + step })
    // A solid box never lands on another one: it moves to the nearest clear spot.
    if (isSolid(kind) && !allowOverlap) {
      const taken = [...rects].filter(([key, r]) => !removed.has(key) && isSolid(r.kind)).map(([, r]) => r)
      const spot = nearestClearSpot(rect, taken)
      if (spot !== rect) { rect = spot; nudged++ }
    }
    const element: ElementDraft = { ...boardElementDefaults(kind), ...rect, ...fields }
    if (kind === 'note' && fields.media === undefined) delete element.media
    plan.adds.push({ ...(ref ? { ref } : {}), element })
    rects.set(ref ? `ref:${ref}` : `add:${plan.adds.length}`, { ...rect, kind })
    return rect
  }

  /** A stored endpoint: a ref from this batch (`ref:x`, resolved when ids are minted), a
   *  live element/widget id, or a free point. */
  const endpoint = (v: unknown, side: unknown): BoardEndpoint | undefined => {
    const s = BOARD_SIDES.includes(side as BoardSide) && side !== 'auto' ? { side: side as BoardSide } : {}
    if (typeof v === 'string' && v) {
      if (rects.has(`ref:${v}`)) return { id: `ref:${v}`, ...s }
      if (!removed.has(v) && rects.has(v)) return { id: v, ...s }
      return undefined
    }
    if (isObj(v) && finite(v.x) && finite(v.y)) return { x: clampPos(v.x), y: clampPos(v.y) }
    return undefined
  }
  /** The legacy box + dir of a bound connector, so older clients still draw it right. */
  const boxes = () => {
    const m = new Map<string, FracBox>()
    for (const [k, r] of rects) m.set(k, r)
    return m
  }
  const bound = (kind: BoardElementKind, from: BoardEndpoint, to: BoardEndpoint, fields: ElementPatch, ref?: string) => {
    const cache = connectorCache({ from, to, route: fields.route, thickness: fields.thickness, content: fields.content }, boxes(), canvas)
    const geom = cache ? { fx: cache.fx, fy: cache.fy, fw: cache.fw, fh: cache.fh } : {}
    addDraft(kind, ref, geom, { ...fields, from, to, ...(cache ? { dir: cache.dir, ...(cache.reverse ? { reverse: true } : {}) } : {}) })
  }

  // Templates expand in place into plain ops (never into another template).
  const queue: Record<string, unknown>[] = []
  let expanded = 0
  for (const raw of rawOps.slice(0, MAX_ELEMENT_OPS)) {
    if (!isObj(raw)) { warn('Skipped a non-object op.'); continue }
    queue.push(raw)
  }

  for (let qi = 0; qi < queue.length; qi++) {
    const raw = queue[qi]!
    switch (raw.op) {
      case 'add': {
        const kind = raw.kind as BoardElementKind
        if (!BOARD_ELEMENT_KINDS.includes(kind)) { warn(`Unknown kind "${String(raw.kind)}". Kinds: ${BOARD_ELEMENT_KINDS.join(', ')}.`); break }
        const ref = typeof raw.ref === 'string' && raw.ref ? raw.ref.slice(0, 40) : undefined
        const fields = readFields(raw, kind, warn, endpoint)
        if (fields.from && fields.to) bound(kind, fields.from, fields.to, fields, ref)
        else addDraft(kind, ref, readGeom(raw), fields, raw.overlap === true)
        break
      }
      case 'update': {
        const id = typeof raw.id === 'string' ? raw.id : undefined
        if (!id || !byId.has(id)) { warn(`update: no element "${String(raw.id)}" (call op:"list" for ids).`); break }
        const patch: ElementPatch = { ...readFields(raw, byId.get(id)!.kind, warn, endpoint) }
        const g = readGeom(raw)
        if (g.fx !== undefined || g.fy !== undefined || g.fw !== undefined || g.fh !== undefined) {
          const cur = rects.get(id)!
          const next = fit({ ...cur, ...g })
          Object.assign(patch, next)
          rects.set(id, { ...next, kind: cur.kind })
        }
        if (Object.keys(patch).length) plan.updates.push({ id, patch })
        break
      }
      case 'remove': {
        const id = typeof raw.id === 'string' ? raw.id : undefined
        if (!id || !byId.has(id)) { warn(`remove: no element "${String(raw.id)}".`); break }
        removed.add(id)
        plan.removes.push(id)
        break
      }
      case 'connect': {
        const kind: BoardElementKind = raw.kind === 'line' ? 'line' : 'arrow'
        const from = endpoint(raw.from, raw.fromSide)
        const to = endpoint(raw.to, raw.toSide)
        if (!from || !to) {
          warn(`connect: unknown from/to ("${String(raw.from)}" → "${String(raw.to)}"). Use an element or widget id, a ref added earlier, or {x,y}.`)
          break
        }
        bound(kind, from, to, readFields(raw, kind, warn))
        break
      }
      case 'diagram': {
        planDiagram(raw, addDraft, bound, freeOrigin, warn)
        break
      }
      case 'template': {
        const out = expandTemplate(raw, isObj(raw.at) && finite(raw.at.x) && finite(raw.at.y) ? { x: clampPos(raw.at.x), y: clampPos(raw.at.y) } : freeOrigin())
        if ('error' in out) { warn(out.error); break }
        const room = MAX_TEMPLATE_OPS - expanded
        if (out.ops.length > room) warn(`Template trimmed to ${room} ops.`)
        const ops = out.ops.slice(0, Math.max(0, room)).filter((o) => o.op !== 'template')
        expanded += ops.length
        queue.splice(qi + 1, 0, ...ops)
        break
      }
      case 'present': {
        const p = (plan.present ??= { ids: [], refs: [] })
        for (const k of Array.isArray(raw.ids) ? raw.ids.filter((x): x is string => typeof x === 'string') : []) {
          if (rects.has(`ref:${k}`)) p.refs.push(k)
          else if (rects.has(k)) p.ids.push(k)
          else warn(`present: no frame "${k}".`)
        }
        break
      }
      case 'focus': {
        const list = Array.isArray(raw.ids) ? raw.ids.filter((x): x is string => typeof x === 'string') : []
        const f = (plan.focus ??= { ids: [], refs: [], added: false, all: false })
        if (list.includes('all')) f.all = true
        if (!list.length) f.added = true
        for (const k of list) {
          if (rects.has(`ref:${k}`)) f.refs.push(k)
          else if (rects.has(k)) f.ids.push(k)
        }
        break
      }
      case 'list': {
        plan.list = {
          offset: finite(raw.offset) ? Math.max(0, Math.floor(raw.offset)) : 0,
          limit: finite(raw.limit) ? Math.min(200, Math.max(1, Math.floor(raw.limit))) : 60
        }
        break
      }
      default:
        warn(`Unknown op "${String(raw.op)}". Ops: add, update, remove, connect, diagram, template, focus, present, list.`)
    }
  }
  if (nudged) warn(`Moved ${nudged} new box${nudged === 1 ? '' : 'es'} to the nearest clear spot — ${nudged === 1 ? 'it' : 'they'} would have covered another box (add overlap:true to allow it). For connected ideas, op "diagram" lays everything out for you.`)
  return plan
}

function planDiagram(
  raw: Record<string, unknown>,
  addDraft: (kind: BoardElementKind, ref: string | undefined, geom: Partial<Rect>, fields: ElementPatch) => Rect,
  bound: (kind: BoardElementKind, from: BoardEndpoint, to: BoardEndpoint, fields: ElementPatch) => void,
  freeOrigin: () => { x: number, y: number },
  warn: (m: string) => void
) {
  const nodes: DiagramNode[] = []
  for (const n of Array.isArray(raw.nodes) ? raw.nodes : []) {
    if (!isObj(n) || typeof n.ref !== 'string' || !n.ref) continue
    if (nodes.length >= MAX_DIAGRAM_NODES) { warn(`Diagram capped at ${MAX_DIAGRAM_NODES} nodes.`); break }
    nodes.push({
      ref: n.ref.slice(0, 40),
      label: typeof n.label === 'string' ? n.label.slice(0, 200) : n.ref,
      shape: nodeKind(n.shape),
      ...(colorOf(n.color) ? { color: colorOf(n.color) } : {})
    })
  }
  if (!nodes.length) { warn('diagram needs nodes: [{ref, label}].'); return }
  const edges: DiagramEdge[] = []
  for (const e of Array.isArray(raw.edges) ? raw.edges : []) {
    if (isObj(e) && typeof e.from === 'string' && typeof e.to === 'string') {
      edges.push({ from: e.from, to: e.to, ...(typeof e.label === 'string' && e.label ? { label: e.label.slice(0, 60) } : {}) })
    }
  }
  const r = isObj(raw.region) ? readGeom({ x: raw.region.x, y: raw.region.y, w: raw.region.w, h: raw.region.h }) : {}
  const region: Region | undefined = r.fx !== undefined && r.fy !== undefined && r.fw !== undefined && r.fh !== undefined
    ? { x: r.fx, y: r.fy, w: r.fw, h: r.fh }
    : undefined
  const layout: DiagramLayout = DIAGRAM_LAYOUTS.includes(raw.layout as DiagramLayout) ? raw.layout as DiagramLayout : 'flow'
  const title = typeof raw.frame === 'string' ? raw.frame.slice(0, 120) : ''
  const at = isObj(raw.origin) && finite(raw.origin.x) && finite(raw.origin.y) ? { x: clampPos(raw.origin.x), y: clampPos(raw.origin.y) } : freeOrigin()
  // A framed diagram sits inside its frame, below the title.
  const origin = title ? { x: at.x + 0.02, y: at.y + 0.07 } : at
  const { placed, warnings, region: used } = layoutDiagram(nodes, edges, {
    direction: raw.direction === 'right' ? 'right' : 'down',
    layout,
    ...(region ? { region } : { origin })
  })
  warnings.forEach(warn)
  if (title) {
    const fr = region ? { x: region.x - 0.02, y: region.y - 0.07, w: region.w + 0.04, h: region.h + 0.09 } : { x: at.x, y: at.y, w: used.w + 0.04, h: used.h + 0.09 }
    addDraft('frame', undefined, { fx: fr.x, fy: fr.y, fw: fr.w, fh: fr.h }, { content: title })
  }
  const route: BoardRoute | undefined = BOARD_ROUTES.includes(raw.route as BoardRoute) ? raw.route as BoardRoute : undefined
  const placedRect = new Map(placed.map((p) => [p.ref, p]))
  for (const n of nodes) {
    const p = placedRect.get(n.ref)
    if (!p) continue
    addDraft(n.shape as BoardElementKind, n.ref, p, { content: n.label, ...(n.color ? { color: n.color } : {}) })
  }
  for (const e of edges) {
    if (!placedRect.has(e.from) || !placedRect.has(e.to)) { warn(`Edge ${e.from} → ${e.to} skipped: unknown node.`); continue }
    bound('arrow', { id: `ref:${e.from}` }, { id: `ref:${e.to}` }, { ...(e.label ? { content: e.label } : {}), ...(route ? { route } : {}) })
  }
}

/** One line per element, for `op:"list"` and the tool result. */
export function describeElements(els: BoardElement[], limit = 60, offset = 0): string {
  if (!els.length) return 'No board elements on this screen.'
  const f = (n: number) => n.toFixed(2)
  const ep = (e: BoardEndpoint | undefined) => (!e ? '?' : 'id' in e ? e.id : `(${f(e.x)},${f(e.y)})`)
  const page = els.slice(offset, offset + limit)
  const rows = page.map((e) => {
    const text = (e.content ?? '').replace(/\s+/g, ' ').trim().slice(0, 40)
    const link = e.from && e.to ? ` ${ep(e.from)}→${ep(e.to)}${e.route ? ` ${e.route}` : ''}` : ''
    const src = e.kind === 'link' && e.src ? ` <${e.src.slice(0, 80)}>` : isBoardMediaKind(e.kind) && e.src ? ' +src' : ''
    return `- ${e.id} ${e.kind} at (${f(e.fx)},${f(e.fy)}) ${f(e.fw)}×${f(e.fh)}${link}${text ? ` "${text}"` : ''}${src}${e.media ? ` +${e.media.kind}` : ''}${e.rotation ? ` rotated ${e.rotation}°` : ''}${e.locked ? ' [locked]' : ''}`
  })
  const more = els.length - offset - page.length
  return `${els.length} board element(s)${offset ? `, from #${offset + 1}` : ''}:\n${rows.join('\n')}${more > 0 ? `\n… ${more} more (op:"list", offset:${offset + page.length})` : ''}`
}
