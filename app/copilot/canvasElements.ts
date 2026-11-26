// Pure planner for the `canvas_elements` tool: turns the model's batch of ops into
// concrete board-element adds / updates / removes. No DOM, no stores, no ids minted —
// the host applies the plan in ONE undo step (useDashboards.applyBoardPlan).

import {
  BOARD_ELEMENT_DIRS, BOARD_ELEMENT_KINDS, BOARD_ELEMENT_SIZES, boardElementDefaults, parseNoteMedia,
  type BoardElement, type BoardElementDir, type BoardElementKind
} from '~/utils/dashboard/boardElement'
import { layoutDiagram, MAX_DIAGRAM_NODES, type DiagramEdge, type DiagramNode, type Region } from '~/copilot/diagramLayout'

export const MAX_ELEMENT_OPS = 60
const MAX_CONTENT = 2000
const MIN_FRAC = 0.02
// The canvas scrolls (and zooms out) well past one viewport, so geometry is only
// floored at the origin — the scroll extent can't reach negative space — and kept
// inside a sanity bound that stops a runaway number from making an unreachable box.
const MAX_POS = 50
const MAX_SIZE = 20

export type ElementDraft = Omit<BoardElement, 'id'>
export interface PlannedAdd { ref?: string, element: ElementDraft }
export type ElementPatch = Partial<Omit<BoardElement, 'id' | 'kind'>>
export interface ElementsPlan {
  adds: PlannedAdd[]
  updates: Array<{ id: string, patch: ElementPatch }>
  removes: string[]
  warnings: string[]
}

interface Rect { fx: number, fy: number, fw: number, fh: number }

const clampPos = (n: number) => Math.min(MAX_POS, Math.max(0, n))
const clampSize = (n: number) => Math.min(MAX_SIZE, Math.max(MIN_FRAC, n))
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

function colorOf(v: unknown): string | undefined {
  if (v === '') return ''
  return typeof v === 'string' && /^#[0-9a-f]{3,8}$/i.test(v.trim()) ? v.trim() : undefined
}

/** Fields shared by add and update, validated one by one. Anything off is dropped
 *  (with a warning) rather than failing the whole batch. */
function readFields(raw: Record<string, unknown>, kind: BoardElementKind | undefined, warn: (m: string) => void): ElementPatch {
  const out: ElementPatch = {}
  if (typeof raw.content === 'string') out.content = raw.content.slice(0, MAX_CONTENT)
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
  if (typeof raw.src === 'string') {
    if (/^https:\/\//i.test(raw.src) && raw.src.length <= 2048) out.src = raw.src
    else warn('Ignored src: only https URLs are accepted.')
  }
  if ('media' in raw && raw.media != null) {
    const m = parseNoteMedia(raw.media)
    if (kind && kind !== 'note') warn('media only applies to notes; use kind image/video with src instead.')
    else if (!m) warn('Ignored media: needs {kind:"image"|"video", src:"https://…"}.')
    else out.media = m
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

/** Keep a box reachable once its size is known: on the scrollable canvas, i.e. at or
 *  right/below the origin. Past one viewport is fine — the canvas grows to it. */
function fit(r: Rect): Rect {
  return { fw: clampSize(r.fw), fh: clampSize(r.fh), fx: clampPos(r.fx), fy: clampPos(r.fy) }
}

/**
 * Where a connector from `a` to `b` runs, and how the line box must be oriented so the
 * arrowhead lands on `b`. Edge midpoints on the facing sides; the dominant axis decides.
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
  return { ...r, fw, fx: Math.max(0, r.fx + r.fw / 2 - fw / 2) }
}

/**
 * Plan a batch. `existing` = the screen's current elements; `canvas` = viewport pixels,
 * used only to give new elements their usual default footprint.
 */
export function planElementOps(rawOps: unknown, existing: BoardElement[], canvas: { w: number, h: number } = { w: 1280, h: 720 }): ElementsPlan {
  const plan: ElementsPlan = { adds: [], updates: [], removes: [], warnings: [] }
  const warn = (m: string) => plan.warnings.push(m)
  if (!Array.isArray(rawOps) || !rawOps.length) {
    warn('ops must be a non-empty array.')
    return plan
  }
  if (rawOps.length > MAX_ELEMENT_OPS) warn(`Only the first ${MAX_ELEMENT_OPS} ops were applied.`)

  const byId = new Map(existing.map((e) => [e.id, e]))
  const rects = new Map<string, Rect>(existing.map((e) => [e.id, e]))
  const removed = new Set<string>()
  let cascade = 0

  const addDraft = (kind: BoardElementKind, ref: string | undefined, geom: Partial<Rect>, fields: ElementPatch) => {
    const size = BOARD_ELEMENT_SIZES[kind]
    const fw = geom.fw ?? size.w / canvas.w
    const fh = geom.fh ?? size.h / canvas.h
    // No position: cascade from the middle so a batch doesn't stack on one spot.
    const step = cascade++ * 0.03
    const rect = fit({ fw, fh, fx: geom.fx ?? 0.5 - fw / 2 + step, fy: geom.fy ?? 0.5 - fh / 2 + step })
    const element: ElementDraft = { ...boardElementDefaults(kind), ...rect, ...fields }
    if (kind === 'note' && fields.media === undefined) delete element.media
    plan.adds.push({ ...(ref ? { ref } : {}), element })
    if (ref) rects.set(`ref:${ref}`, rect)
    return rect
  }

  const lookup = (key: unknown): Rect | undefined => {
    if (typeof key !== 'string') return undefined
    return rects.get(`ref:${key}`) ?? (removed.has(key) ? undefined : rects.get(key))
  }

  for (const raw of rawOps.slice(0, MAX_ELEMENT_OPS)) {
    if (!isObj(raw)) { warn('Skipped a non-object op.'); continue }
    switch (raw.op) {
      case 'add': {
        const kind = raw.kind as BoardElementKind
        if (!BOARD_ELEMENT_KINDS.includes(kind)) { warn(`Unknown kind "${String(raw.kind)}". Kinds: ${BOARD_ELEMENT_KINDS.join(', ')}.`); break }
        const ref = typeof raw.ref === 'string' && raw.ref ? raw.ref.slice(0, 40) : undefined
        addDraft(kind, ref, readGeom(raw), readFields(raw, kind, warn))
        break
      }
      case 'update': {
        const id = typeof raw.id === 'string' ? raw.id : undefined
        if (!id || !byId.has(id)) { warn(`update: no element "${String(raw.id)}" (call op:"list" for ids).`); break }
        const patch: ElementPatch = { ...readFields(raw, byId.get(id)!.kind, warn) }
        const g = readGeom(raw)
        if (g.fx !== undefined || g.fy !== undefined || g.fw !== undefined || g.fh !== undefined) {
          const cur = rects.get(id)!
          const next = fit({ ...cur, ...g })
          Object.assign(patch, next)
          rects.set(id, next)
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
        const a = lookup(raw.from)
        const b = lookup(raw.to)
        if (!a || !b) { warn(`connect: unknown from/to ("${String(raw.from)}" → "${String(raw.to)}"). Use an element id or a ref added earlier.`); break }
        const kind: BoardElementKind = raw.kind === 'line' ? 'line' : 'arrow'
        const g = connectGeometry(a, b)
        const fields = readFields(raw, kind, warn)
        addDraft(kind, undefined, widenForLabel({ fx: g.fx, fy: g.fy, fw: g.fw, fh: g.fh }, fields.content), { ...fields, dir: g.dir, reverse: g.reverse || undefined })
        break
      }
      case 'diagram': {
        planDiagram(raw, plan, addDraft, warn)
        break
      }
      case 'list': break
      default:
        warn(`Unknown op "${String(raw.op)}". Ops: add, update, remove, connect, diagram, list.`)
    }
  }
  return plan
}

function planDiagram(
  raw: Record<string, unknown>,
  plan: ElementsPlan,
  addDraft: (kind: BoardElementKind, ref: string | undefined, geom: Partial<Rect>, fields: ElementPatch) => Rect,
  warn: (m: string) => void
) {
  const nodes: DiagramNode[] = []
  for (const n of Array.isArray(raw.nodes) ? raw.nodes : []) {
    if (!isObj(n) || typeof n.ref !== 'string' || !n.ref) continue
    if (nodes.length >= MAX_DIAGRAM_NODES) { warn(`Diagram capped at ${MAX_DIAGRAM_NODES} nodes.`); break }
    nodes.push({
      ref: n.ref.slice(0, 40),
      label: typeof n.label === 'string' ? n.label.slice(0, 200) : n.ref,
      shape: n.shape === 'ellipse' || n.shape === 'note' ? n.shape : 'rect',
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
  const { placed, warnings } = layoutDiagram(nodes, edges, { direction: raw.direction === 'right' ? 'right' : 'down', region })
  warnings.forEach(warn)
  const placedRect = new Map(placed.map((p) => [p.ref, p]))
  for (const n of nodes) {
    const p = placedRect.get(n.ref)
    if (!p) continue
    addDraft(n.shape ?? 'rect', n.ref, p, { content: n.label, ...(n.color ? { color: n.color } : {}) })
  }
  for (const e of edges) {
    const a = placedRect.get(e.from)
    const b = placedRect.get(e.to)
    if (!a || !b) { warn(`Edge ${e.from} → ${e.to} skipped: unknown node.`); continue }
    const g = connectGeometry(a, b)
    addDraft('arrow', undefined, widenForLabel({ fx: g.fx, fy: g.fy, fw: g.fw, fh: g.fh }, e.label), {
      dir: g.dir,
      ...(g.reverse ? { reverse: true } : {}),
      ...(e.label ? { content: e.label } : {})
    })
  }
}

/** One line per element, for `op:"list"` and the tool result. */
export function describeElements(els: BoardElement[], limit = 40): string {
  if (!els.length) return 'No board elements on this screen.'
  const f = (n: number) => n.toFixed(2)
  const rows = els.slice(0, limit).map((e) => {
    const text = (e.content ?? '').replace(/\s+/g, ' ').trim().slice(0, 40)
    return `- ${e.id} ${e.kind} at (${f(e.fx)},${f(e.fy)}) ${f(e.fw)}×${f(e.fh)}${text ? ` "${text}"` : ''}${e.media ? ` +${e.media.kind}` : ''}${e.locked ? ' [locked]' : ''}`
  })
  return `${els.length} board element(s):\n${rows.join('\n')}${els.length > limit ? `\n… ${els.length - limit} more` : ''}`
}
