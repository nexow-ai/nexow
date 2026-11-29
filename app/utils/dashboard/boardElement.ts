// Whiteboard board elements: freeform annotations (text, sticky notes, shapes,
// lines, arrows, uploaded images/videos) that live in their own layer on a
// screen — NOT widgets. They render natively (no sandbox iframe), may overlap
// each other and the widgets freely (no drag collision), and each one paints
// either UNDER the widget boxes or ABOVE them (`above`). Stored on the
// Dashboard as an optional `boardElements` array so older persisted payloads
// load unchanged, and ride the same whole-tree persistence / undo / sync as
// the rest of the layout.

export const BOARD_ELEMENT_KINDS = [
  'text', 'note', 'rect', 'ellipse', 'line', 'arrow', 'image', 'video',
  // Flowchart shapes: drawn like rect/ellipse, a centred label inside.
  'diamond', 'triangle', 'hexagon', 'parallelogram', 'cylinder',
  // Content cards: a titled section, a link, a markdown doc, a checklist, a mermaid
  // diagram or chart. Their text lives in `content` like every other kind.
  'frame', 'link', 'doc', 'checklist', 'mermaid',
  // A freehand pen stroke: `points` inside its box, drawn like a line (color, thickness).
  'draw'
] as const
export type BoardElementKind = (typeof BOARD_ELEMENT_KINDS)[number]

/** Kinds drawn as a closed outline with a centred label (fill toggle, thickness). */
export const BOARD_SHAPE_KINDS: readonly BoardElementKind[] = ['rect', 'ellipse', 'diamond', 'triangle', 'hexagon', 'parallelogram', 'cylinder']
export const isBoardShapeKind = (k: string): boolean => BOARD_SHAPE_KINDS.includes(k as BoardElementKind)
export const isBoardLinearKind = (k: string): k is 'line' | 'arrow' => k === 'line' || k === 'arrow'

/** A side of a box a connector attaches to; 'auto' (or absent) picks the facing side. */
export type BoardSide = 'auto' | 't' | 'r' | 'b' | 'l'
export const BOARD_SIDES: readonly BoardSide[] = ['auto', 't', 'r', 'b', 'l']
/**
 * One end of a connector: bound to a box (a board element, a widget or a group, by id)
 * so it follows it around, or a free point in canvas fractions.
 */
export type BoardEndpoint = { id: string; side?: BoardSide } | { x: number; y: number }
export type BoardRoute = 'straight' | 'elbow' | 'curve'
export const BOARD_ROUTES: readonly BoardRoute[] = ['straight', 'elbow', 'curve']
export type BoardHead = 'end' | 'start' | 'both' | 'none'
export const BOARD_HEADS: readonly BoardHead[] = ['end', 'start', 'both', 'none']

/** Orientation of a line/arrow inside its box. */
export type BoardElementDir = 'h' | 'v' | 'dd' | 'du'
export const BOARD_ELEMENT_DIRS: BoardElementDir[] = ['h', 'dd', 'du', 'v']

export interface BoardNoteMedia {
  kind: 'image' | 'video'
  src: string
}

/** A note's media, or undefined when it isn't a usable https image or video. */
export function parseNoteMedia(value: unknown): BoardNoteMedia | undefined {
  if (!value || typeof value !== 'object') return undefined
  const v = value as Record<string, unknown>
  if (v.kind !== 'image' && v.kind !== 'video') return undefined
  if (typeof v.src !== 'string' || !/^https:\/\//i.test(v.src) || v.src.length > 2048) return undefined
  return { kind: v.kind, src: v.src }
}

export interface BoardElement {
  id: string
  kind: BoardElementKind
  // Geometry as fractions of the canvas viewport (0..1), same convention as
  // widgets, so elements scale with the screen and stay glued to the layout.
  fx: number
  fy: number
  fw: number
  fh: number
  /** Paint above the widget boxes instead of under them. */
  above?: boolean
  /** Text content: the text itself, a note's body, a shape's centred label. */
  content?: string
  /** Public media URL for image/video elements (Supabase profile-posts). */
  src?: string
  /** Ink (stroke/text) color; for notes, the paper color. Empty = theme ink. */
  color?: string
  fontSize?: number
  thickness?: number
  /** Shapes: translucent interior fill on/off. */
  filled?: boolean
  /** Lines/arrows: orientation inside the box. */
  dir?: BoardElementDir
  /** Lines/arrows: swap start and end (the arrowhead lands on the other end), so an
   *  arrow can point left / up / up-left without needing four more `dir` values. */
  reverse?: boolean
  /** Sticky notes: a picture or clip shown on the paper above the text. Public https
   *  URL (same bucket as image/video elements), never raw bytes. */
  media?: BoardNoteMedia
  /** Read-only: blocks drag/resize/edit of just this element. */
  locked?: boolean
  /** Lines/arrows: what each end attaches to. With both set the connector is drawn
   *  between them at render time and fx…fh is only the box it had when made. */
  from?: BoardEndpoint
  to?: BoardEndpoint
  /** Lines/arrows: how a bound connector runs. Absent = straight. */
  route?: BoardRoute
  /** Lines/arrows: which ends get an arrowhead. Absent = the kind decides (arrow → end). */
  head?: BoardHead
  /** Degrees clockwise about the box's centre. Absent = upright. Lines and frames don't turn. */
  rotation?: number
  /** Pen strokes: x,y pairs as fractions (0..1) of the element's own box, so moving or
   *  resizing the box moves and stretches the stroke. */
  points?: number[]
}

/** Can this kind be turned? A connector's angle is its ends'; a frame holds an upright region. */
export const isBoardRotatableKind = (k: string): boolean => !isBoardLinearKind(k) && k !== 'frame'

/** An angle in degrees as stored: (-180, 180], a tenth of a degree, upright = undefined. */
export function normalizeRotation(deg: number): number | undefined {
  if (!Number.isFinite(deg)) return undefined
  let a = ((deg % 360) + 360) % 360
  if (a > 180) a -= 360
  a = Math.round(a * 10) / 10
  // `=== 0` matches -0 too.
  return a === 0 ? undefined : a
}

/** The most points one stroke keeps (x,y pairs); a longer one is thinned. */
export const MAX_STROKE_POINTS = 1000

/** A pen stroke's points from untrusted input: finite x,y pairs clamped to the box. */
export function parseStrokePoints(v: unknown): number[] | undefined {
  if (!Array.isArray(v) || v.length < 4) return undefined
  const nums = v.filter((n): n is number => typeof n === 'number' && Number.isFinite(n))
  if (nums.length !== v.length || nums.length % 2) return undefined
  const step = Math.max(1, Math.ceil(nums.length / 2 / MAX_STROKE_POINTS))
  const out: number[] = []
  for (let i = 0; i < nums.length; i += 2 * step) {
    out.push(Math.round(Math.min(1, Math.max(0, nums[i]!)) * 1e4) / 1e4, Math.round(Math.min(1, Math.max(0, nums[i + 1]!)) * 1e4) / 1e4)
  }
  return out.length >= 4 ? out : undefined
}

/** A bound end, or undefined for a free point / nothing. */
export function endpointId(e: BoardEndpoint | undefined): string | undefined {
  return e && 'id' in e && typeof e.id === 'string' ? e.id : undefined
}

/** Parse one endpoint from untrusted input (a tool call, a synced doc). */
export function parseEndpoint(v: unknown): BoardEndpoint | undefined {
  if (typeof v === 'string' && v) return { id: v.slice(0, 80) }
  if (!v || typeof v !== 'object') return undefined
  const o = v as Record<string, unknown>
  if (typeof o.id === 'string' && o.id) {
    const side = BOARD_SIDES.includes(o.side as BoardSide) ? (o.side as BoardSide) : undefined
    return side && side !== 'auto' ? { id: o.id.slice(0, 80), side } : { id: o.id.slice(0, 80) }
  }
  const ok = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)
  if (ok(o.x) && ok(o.y)) return { x: Math.max(0, o.x), y: Math.max(0, o.y) }
  return undefined
}

/** Which ends of a line/arrow carry a head. */
export function boardHeads(el: Pick<BoardElement, 'kind' | 'head'>): { start: boolean; end: boolean } {
  const head = el.head ?? (el.kind === 'arrow' ? 'end' : 'none')
  return { start: head === 'start' || head === 'both', end: head === 'end' || head === 'both' }
}

/** Checklist content: one item per line, `- [ ] todo` / `- [x] done` (a bare line is open). */
export function parseChecklist(content: string | undefined): Array<{ done: boolean; text: string }> {
  return (content ?? '').split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
    const m = /^(?:[-*]\s*)?\[( |x|X)\]\s*(.*)$/.exec(l)
    return m ? { done: m[1] !== ' ', text: m[2] ?? '' } : { done: false, text: l.replace(/^[-*]\s+/, '') }
  })
}

/** Flip item `index` of a checklist's content, keeping every other line as written. */
export function toggleChecklistItem(content: string | undefined, index: number): string {
  let i = -1
  return (content ?? '').split('\n').map((line) => {
    if (!line.trim()) return line
    if (++i !== index) return line
    const item = parseChecklist(line)[0]!
    return `- [${item.done ? ' ' : 'x'}] ${item.text}`
  }).join('\n')
}

/** A link card's target, only when it is a plain http(s) URL — never javascript:/data:. */
export function safeLinkHref(src: string | undefined): string | null {
  const v = (src ?? '').trim()
  if (!/^https?:\/\//i.test(v) || v.length > 2048) return null
  try { return new URL(v).href } catch { return null }
}

/** Default pixel footprint per kind (drop-centred, clamped to the canvas). */
export const BOARD_ELEMENT_SIZES: Record<BoardElementKind, { w: number; h: number }> = {
  text: { w: 260, h: 120 },
  note: { w: 220, h: 220 },
  rect: { w: 260, h: 180 },
  ellipse: { w: 240, h: 180 },
  line: { w: 280, h: 100 },
  arrow: { w: 280, h: 100 },
  image: { w: 320, h: 240 },
  video: { w: 360, h: 240 },
  diamond: { w: 220, h: 180 },
  triangle: { w: 220, h: 190 },
  hexagon: { w: 240, h: 180 },
  parallelogram: { w: 260, h: 150 },
  cylinder: { w: 200, h: 220 },
  frame: { w: 640, h: 420 },
  link: { w: 300, h: 110 },
  doc: { w: 380, h: 340 },
  checklist: { w: 260, h: 220 },
  mermaid: { w: 480, h: 340 },
  draw: { w: 200, h: 120 }
}

/** Ink swatches ('' = follow the theme's text color). */
export const BOARD_PALETTE = ['', '#ef4444', '#f97316', '#eab308', '#22c55e', '#3b82f6', '#a855f7'] as const

/** Sticky-note paper colors (notes keep dark text on pastel paper). */
export const BOARD_NOTE_COLORS = ['#fef08a', '#fed7aa', '#fbcfe8', '#bbf7d0', '#bfdbfe', '#e9d5ff'] as const

export const BOARD_FONT_SIZES = { min: 10, max: 48, step: 2 } as const
export const BOARD_THICKNESS = { min: 1, max: 12, step: 1 } as const

/** Insert order + icon per kind. Shared by every surface that offers the whole
 *  set at once — the canvas context menu, the empty screen, and the toolbar's
 *  quick-insert flash — so the three can never drift apart. */
export const BOARD_INSERT_MENU: { kind: BoardElementKind; icon: string; /** Context menu only — kept off the
 *  empty-screen palette, which would otherwise wrap into a wall of buttons. */ menuOnly?: true }[] = [
  { kind: 'image', icon: 'i-lucide-image' },
  { kind: 'video', icon: 'i-lucide-video' },
  { kind: 'text', icon: 'i-lucide-type' },
  { kind: 'note', icon: 'i-lucide-sticky-note' },
  { kind: 'rect', icon: 'i-lucide-square' },
  { kind: 'ellipse', icon: 'i-lucide-circle' },
  { kind: 'line', icon: 'i-lucide-minus' },
  { kind: 'arrow', icon: 'i-lucide-move-up-right' },
  { kind: 'diamond', icon: 'i-lucide-diamond', menuOnly: true },
  { kind: 'triangle', icon: 'i-lucide-triangle', menuOnly: true },
  { kind: 'hexagon', icon: 'i-lucide-hexagon', menuOnly: true },
  { kind: 'parallelogram', icon: 'i-lucide-rectangle-horizontal', menuOnly: true },
  { kind: 'cylinder', icon: 'i-lucide-database', menuOnly: true },
  { kind: 'frame', icon: 'i-lucide-frame' },
  { kind: 'link', icon: 'i-lucide-link' },
  { kind: 'doc', icon: 'i-lucide-file-text' },
  { kind: 'checklist', icon: 'i-lucide-list-checks' },
  { kind: 'mermaid', icon: 'i-lucide-chart-network' }
]

/** Fresh element of `kind` with per-kind defaults (geometry filled by caller). */
export function boardElementDefaults(kind: BoardElementKind): Pick<BoardElement, 'kind' | 'content' | 'src' | 'color' | 'fontSize' | 'thickness' | 'filled' | 'dir'> {
  return {
    kind,
    content: '',
    src: '',
    color: kind === 'note' ? BOARD_NOTE_COLORS[0] : '',
    fontSize: kind === 'doc' || kind === 'checklist' || kind === 'link' ? 14 : 16,
    thickness: kind === 'draw' ? 3 : 2,
    filled: kind !== 'frame',
    dir: 'h'
  }
}

export function isBoardMediaKind(kind: BoardElementKind): kind is 'image' | 'video' {
  return kind === 'image' || kind === 'video'
}

/**
 * Does this element carry content of its own — a media source, or text?
 *
 * The phone stack is what this answers for. Reflow throws positions away, and an
 * annotation whose whole meaning IS its position (a frame drawn around a cluster
 * of widgets, a connector arrow between two of them) says nothing as a row in a
 * column, so it sits the small-screen layout out. A photo, a video, a note or a
 * labelled shape still says exactly what it said — it is content the user put on
 * the screen, and it has to survive the trip to a phone rather than quietly
 * disappearing there.
 */
export function boardElementHasContent(el: Pick<BoardElement, 'kind' | 'src' | 'content'>): boolean {
  if (isBoardMediaKind(el.kind)) return !!(el.src ?? '').trim()
  // A frame's title names a region of the canvas — meaningless as a row in a column.
  if (el.kind === 'frame') return false
  if (el.kind === 'link') return !!safeLinkHref(el.src)
  // A scribble's meaning is where it was drawn.
  if (el.kind === 'draw') return false
  return !!(el.content ?? '').trim()
}

/**
 * The screen's board elements, minus any that cannot render: not an object, no id,
 * or geometry that isn't a finite number (a NaN fx turns every derived px into NaN).
 *
 * Unknown KINDS are deliberately kept. The layout is one whole-tree, last-writer-wins
 * document: an older client that dropped a kind a newer client added would save the
 * tree back without it, deleting it for everyone.
 */
export function sanitizeBoardElements(list: unknown): BoardElement[] | undefined {
  if (list === undefined) return undefined
  if (!Array.isArray(list)) return []
  const ok = (n: unknown) => typeof n === 'number' && Number.isFinite(n)
  return list.filter((e): e is BoardElement =>
    !!e && typeof e === 'object'
    && typeof (e as BoardElement).id === 'string' && !!(e as BoardElement).id
    && typeof (e as BoardElement).kind === 'string'
    && ok((e as BoardElement).fx) && ok((e as BoardElement).fy)
    && ok((e as BoardElement).fw) && ok((e as BoardElement).fh))
}

const BOARD_MAX_CONTENT = 20000

/**
 * A board element rebuilt field by field from untrusted input (a paste — the clipboard
 * can hold anything another page put there), or null when it isn't one. Unknown fields,
 * the id and the lock are dropped; URLs must be https (media) or http(s) (links).
 */
export function cleanBoardElement(raw: unknown): Omit<BoardElement, 'id'> | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const kind = r.kind as BoardElementKind
  if (!BOARD_ELEMENT_KINDS.includes(kind)) return null
  const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
  if (!num(r.fx) || !num(r.fy) || !num(r.fw) || !num(r.fh)) return null
  const out: Omit<BoardElement, 'id'> = {
    kind,
    fx: Math.max(0, r.fx), fy: Math.max(0, r.fy), fw: Math.max(0.005, r.fw), fh: Math.max(0.005, r.fh)
  }
  if (typeof r.content === 'string') out.content = r.content.slice(0, BOARD_MAX_CONTENT)
  if (typeof r.src === 'string') {
    const ok = kind === 'link' ? !!safeLinkHref(r.src) : /^https:\/\//i.test(r.src) && r.src.length <= 2048
    if (ok) out.src = r.src
  }
  if (typeof r.color === 'string' && (r.color === '' || /^#[0-9a-f]{3,8}$/i.test(r.color))) out.color = r.color
  if (num(r.fontSize)) out.fontSize = Math.min(48, Math.max(10, Math.round(r.fontSize)))
  if (num(r.thickness)) out.thickness = Math.min(12, Math.max(1, Math.round(r.thickness)))
  if (typeof r.filled === 'boolean') out.filled = r.filled
  if (typeof r.above === 'boolean') out.above = r.above
  if (typeof r.reverse === 'boolean') out.reverse = r.reverse
  if (BOARD_ELEMENT_DIRS.includes(r.dir as BoardElementDir)) out.dir = r.dir as BoardElementDir
  if (BOARD_ROUTES.includes(r.route as BoardRoute)) out.route = r.route as BoardRoute
  if (BOARD_HEADS.includes(r.head as BoardHead)) out.head = r.head as BoardHead
  const media = parseNoteMedia(r.media)
  if (media && kind === 'note') out.media = media
  if (num(r.rotation) && isBoardRotatableKind(kind)) {
    const rot = normalizeRotation(r.rotation)
    if (rot !== undefined) out.rotation = rot
  }
  const points = kind === 'draw' ? parseStrokePoints(r.points) : undefined
  if (points) out.points = points
  const from = parseEndpoint(r.from)
  const to = parseEndpoint(r.to)
  if (from && to && isBoardLinearKind(kind)) { out.from = from; out.to = to }
  return out
}

/**
 * `el` with each bound end's id passed through `map`. When an end's target has no
 * mapping (it didn't travel), both bindings are dropped and the line is drawn from its
 * stored box, which the live canvas keeps where the arrow was.
 */
export function remapBoardEnds(el: BoardElement, map: (id: string) => string | undefined): BoardElement {
  if (!el.from && !el.to) return el
  const fix = (e: BoardEndpoint | undefined): BoardEndpoint | undefined | null => {
    if (!e) return undefined
    const id = endpointId(e)
    if (!id) return e
    const next = map(id)
    return next ? { ...(e as { id: string; side?: BoardSide }), id: next } : null
  }
  const from = fix(el.from)
  const to = fix(el.to)
  if (from === null || to === null || !from || !to) {
    const { from: _from, to: _to, ...rest } = el
    return rest
  }
  return { ...el, from, to }
}

/** A screen's elements with fresh ids (an install), arrows rebound to the new ids of the
 *  elements they join and, through `outside`, of the widgets/groups they attach to. */
export function reidBoardElements(els: readonly BoardElement[], newId: () => string, outside: (id: string) => string | undefined): BoardElement[] {
  const ids = new Map(els.map((e) => [e.id, newId()]))
  return els.map((e) => remapBoardEnds({ ...e, id: ids.get(e.id)! }, (id) => ids.get(id) ?? outside(id)))
}
