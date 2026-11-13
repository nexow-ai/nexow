// The image editor's model: a NON-DESTRUCTIVE list of operations replayed over the
// original bitmap. Pure geometry plus one canvas renderer that takes its canvas factory
// as a parameter, so everything here runs (and is tested) without a DOM.
//
// Every op is expressed in the coordinates of the image AS IT IS when the op is applied
// (after the ops before it). A crop drawn after a rotation is in rotated pixels; a stroke
// drawn after a resize is in resized pixels. Replaying in order is therefore exact, and
// undo is just "replay one op fewer".

export interface Size { w: number; h: number }
export interface Point { x: number; y: number }
export interface Rect { x: number; y: number; w: number; h: number }

export type ShapeKind = 'rect' | 'ellipse' | 'arrow'

/** The editor's tools. `pan` and `resize` leave the drag to the zoom; the rest draw. */
export type ImageTool = 'pan' | 'crop' | 'draw' | 'text' | 'rect' | 'ellipse' | 'arrow' | 'resize'

export type ImageOp =
  | { type: 'crop'; rect: Rect }
  /** 90° clockwise (1) or counter-clockwise (-1). */
  | { type: 'rotate'; dir: 1 | -1 }
  | { type: 'flip'; axis: 'h' | 'v' }
  | { type: 'resize'; w: number; h: number }
  | { type: 'draw'; color: string; width: number; points: Point[] }
  | { type: 'text'; at: Point; text: string; color: string; size: number }
  | { type: 'shape'; shape: ShapeKind; from: Point; to: Point; color: string; width: number }

/** Canvas 2D setTransform arguments: x' = a·x + c·y + e, y' = b·x + d·y + f. */
export type Matrix = [a: number, b: number, c: number, d: number, e: number, f: number]

/** Longest edge a resize may produce. Browsers cap canvases near 16k (Safari lower by area). */
export const MAX_EDGE = 16384

export function clamp(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), hi)
}

// ─────────────────────────────── geometry ───────────────────────────────

/** The image's size after one op. */
export function opSize(size: Size, op: ImageOp): Size {
  switch (op.type) {
    case 'crop': return { w: op.rect.w, h: op.rect.h }
    case 'rotate': return { w: size.h, h: size.w }
    case 'resize': return { w: op.w, h: op.h }
    default: return size
  }
}

/** The image's size after a list of ops. */
export function opsSize(size: Size, ops: readonly ImageOp[]): Size {
  return ops.reduce(opSize, size)
}

/** The transform that maps source pixels onto the op's output canvas, for the geometric
 *  ops. Drawing ops paint over the image in place and have none. */
export function opMatrix(size: Size, op: ImageOp): Matrix | null {
  switch (op.type) {
    case 'crop': return [1, 0, 0, 1, -op.rect.x, -op.rect.y]
    // Clockwise: (x, y) → (h − y, x). Counter-clockwise: (x, y) → (y, w − x).
    case 'rotate': return op.dir === 1 ? [0, 1, -1, 0, size.h, 0] : [0, -1, 1, 0, 0, size.w]
    case 'flip': return op.axis === 'h' ? [-1, 0, 0, 1, size.w, 0] : [1, 0, 0, -1, 0, size.h]
    case 'resize': return [op.w / size.w, 0, 0, op.h / size.h, 0, 0]
    default: return null
  }
}

export function mapPoint(m: Matrix, p: Point): Point {
  return { x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] }
}

/** The rectangle spanned by two points, in either drag direction. */
export function normalizeRect(a: Point, b: Point): Rect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) }
}

/** Whole pixels, inside the image, at least 1×1 — what a crop op stores. */
export function clampRect(r: Rect, bounds: Size): Rect {
  const x = clamp(Math.round(r.x), 0, bounds.w - 1)
  const y = clamp(Math.round(r.y), 0, bounds.h - 1)
  const w = clamp(Math.round(r.x + r.w) - x, 1, bounds.w - x)
  const h = clamp(Math.round(r.y + r.h) - y, 1, bounds.h - y)
  return { x, y, w, h }
}

/** The largest centred rectangle of `ratio` (w/h) inside the image; the whole image when
 *  `ratio` is null. */
export function fitAspect(bounds: Size, ratio: number | null): Rect {
  if (!ratio) return { x: 0, y: 0, w: bounds.w, h: bounds.h }
  let w = bounds.w
  let h = w / ratio
  if (h > bounds.h) {
    h = bounds.h
    w = h * ratio
  }
  return { x: (bounds.w - w) / 2, y: (bounds.h - h) / 2, w, h }
}

/** A new crop rectangle dragged from `a` to `b`, held to `ratio` and to the image. */
export function rectFromDrag(a: Point, b: Point, ratio: number | null, bounds: Size): Rect {
  const ax = clamp(a.x, 0, bounds.w)
  const ay = clamp(a.y, 0, bounds.h)
  const sx = b.x < ax ? -1 : 1
  const sy = b.y < ay ? -1 : 1
  // Room from the anchor towards the drag, in each direction.
  const roomW = sx < 0 ? ax : bounds.w - ax
  const roomH = sy < 0 ? ay : bounds.h - ay
  let w = Math.min(Math.abs(b.x - ax), roomW)
  let h = Math.min(Math.abs(b.y - ay), roomH)
  if (ratio) {
    if (w / ratio > h) h = w / ratio
    else w = h * ratio
    const k = Math.min(1, w > 0 ? roomW / w : 1, h > 0 ? roomH / h : 1)
    w *= k
    h *= k
  }
  return { x: sx < 0 ? ax - w : ax, y: sy < 0 ? ay - h : ay, w, h }
}

export type CropHandle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw' | 'move'

/** Drag one handle of a crop rectangle by `d`. The opposite edge (or corner) stays put; with
 *  a `ratio` the rectangle keeps its shape and shrinks rather than leave the image. */
export function resizeRect(r: Rect, handle: CropHandle, d: Point, ratio: number | null, bounds: Size, min = 8): Rect {
  if (handle === 'move') {
    return { ...r, x: clamp(r.x + d.x, 0, bounds.w - r.w), y: clamp(r.y + d.y, 0, bounds.h - r.h) }
  }
  const minW = Math.min(min, bounds.w)
  const minH = Math.min(min, bounds.h)
  let l = r.x
  let t = r.y
  let rt = r.x + r.w
  let b = r.y + r.h
  if (handle.includes('w')) l = clamp(l + d.x, 0, rt - minW)
  if (handle.includes('e')) rt = clamp(rt + d.x, l + minW, bounds.w)
  if (handle.includes('n')) t = clamp(t + d.y, 0, b - minH)
  if (handle.includes('s')) b = clamp(b + d.y, t + minH, bounds.h)
  if (!ratio) return { x: l, y: t, w: rt - l, h: b - t }

  let w = rt - l
  let h = b - t
  if (handle === 'e' || handle === 'w') h = w / ratio
  else if (handle === 'n' || handle === 's') w = h * ratio
  else if (w / h > ratio) h = w / ratio
  else w = h * ratio

  // Where the rectangle is anchored, and how much room that leaves.
  const cx = (l + rt) / 2
  const cy = (t + b) / 2
  const roomW = handle.includes('w') ? rt : handle.includes('e') ? bounds.w - l : 2 * Math.min(cx, bounds.w - cx)
  const roomH = handle.includes('n') ? b : handle.includes('s') ? bounds.h - t : 2 * Math.min(cy, bounds.h - cy)
  const k = Math.min(1, roomW / w, roomH / h)
  w *= k
  h *= k
  const x = handle.includes('w') ? rt - w : handle.includes('e') ? l : cx - w / 2
  const y = handle.includes('n') ? b - h : handle.includes('s') ? t : cy - h / 2
  return { x, y, w, h }
}

/** The resize form: one side typed, the other following it when the aspect is locked. */
export function lockedResize(cur: Size, edit: { w?: number; h?: number }, lock: boolean): Size {
  const side = (v: number) => clamp(Math.round(v) || 1, 1, MAX_EDGE)
  if (edit.w !== undefined) {
    const w = side(edit.w)
    return { w, h: lock ? side((w * cur.h) / cur.w) : cur.h }
  }
  if (edit.h !== undefined) {
    const h = side(edit.h)
    return { w: lock ? side((h * cur.w) / cur.h) : cur.w, h }
  }
  return cur
}

/** An arrow's head: the tip, its two barbs, and where the shaft should stop so a thick
 *  line doesn't poke through the point. */
export function arrowHead(from: Point, to: Point, width: number): { tip: Point; left: Point; right: Point; base: Point } {
  const len = Math.hypot(to.x - from.x, to.y - from.y)
  const head = Math.min(Math.max(width * 4, 12), Math.max(len, 1))
  const a = Math.atan2(to.y - from.y, to.x - from.x)
  const spread = Math.PI / 7
  return {
    tip: to,
    left: { x: to.x - head * Math.cos(a - spread), y: to.y - head * Math.sin(a - spread) },
    right: { x: to.x - head * Math.cos(a + spread), y: to.y - head * Math.sin(a + spread) },
    base: { x: to.x - head * Math.cos(spread) * Math.cos(a), y: to.y - head * Math.cos(spread) * Math.sin(a) }
  }
}

/** The text tool's font, shared by the live editor and the renderer so they match. */
export function textFont(size: number): string {
  return `600 ${size}px system-ui, -apple-system, "Segoe UI", sans-serif`
}
export const TEXT_LINE_HEIGHT = 1.2

export type AspectPreset = 'free' | '1:1' | '4:3' | '16:9'
export const ASPECT_PRESETS: readonly AspectPreset[] = ['free', '1:1', '4:3', '16:9']

/** A crop preset's width/height ratio; `portrait` turns 4:3 into 3:4. */
export function aspectRatio(preset: AspectPreset, portrait = false): number | null {
  const r = preset === '1:1' ? 1 : preset === '4:3' ? 4 / 3 : preset === '16:9' ? 16 / 9 : null
  return r && portrait ? 1 / r : r
}

// ─────────────────────────────── export ───────────────────────────────

/** How an edited image is encoded: the source's own format where a canvas can write it
 *  (PNG, JPEG, WebP), PNG otherwise (AVIF and BMP have no canvas encoder). */
export function exportTarget(ext: string): { mime: string; quality?: number; ext?: string } {
  switch (ext) {
    case 'png': return { mime: 'image/png' }
    case 'jpg':
    case 'jpeg': return { mime: 'image/jpeg', quality: 0.92 }
    case 'webp': return { mime: 'image/webp', quality: 0.92 }
    default: return { mime: 'image/png', ext: 'png' }
  }
}

// ─────────────────────────────── history ───────────────────────────────

export interface OpHistory {
  done: readonly ImageOp[]
  undone: readonly ImageOp[]
}

export const EMPTY_HISTORY: OpHistory = { done: [], undone: [] }

/** A new op clears the redo stack, as in every editor. */
export function pushOp(h: OpHistory, op: ImageOp): OpHistory {
  return { done: [...h.done, op], undone: [] }
}

export function undoOp(h: OpHistory): OpHistory {
  if (!h.done.length) return h
  return { done: h.done.slice(0, -1), undone: [...h.undone, h.done[h.done.length - 1]!] }
}

export function redoOp(h: OpHistory): OpHistory {
  if (!h.undone.length) return h
  return { done: [...h.done, h.undone[h.undone.length - 1]!], undone: h.undone.slice(0, -1) }
}

// ─────────────────────────────── rendering ───────────────────────────────

/** The bits of a canvas the renderer touches (HTMLCanvasElement, OffscreenCanvas, a fake). */
export interface EditCanvas {
  width: number
  height: number
  getContext(id: '2d'): unknown
}
type Ctx = CanvasRenderingContext2D
export type MakeCanvas<C extends EditCanvas> = (w: number, h: number) => C

function ctx2d(c: EditCanvas): Ctx {
  const ctx = c.getContext('2d') as Ctx | null
  // A canvas past the browser's size or memory limit hands back no context.
  if (!ctx) throw new Error('canvas-unavailable')
  return ctx
}

function strokeStyle(ctx: Ctx, color: string, width: number) {
  ctx.strokeStyle = color
  ctx.fillStyle = color
  ctx.lineWidth = width
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
}

function paint(ctx: Ctx, op: ImageOp) {
  ctx.save()
  if (op.type === 'draw') {
    strokeStyle(ctx, op.color, op.width)
    const [first, ...rest] = op.points
    if (first && !rest.length) {
      ctx.beginPath()
      ctx.arc(first.x, first.y, op.width / 2, 0, Math.PI * 2)
      ctx.fill()
    } else if (first) {
      // Quadratic curves through the midpoints: smooth without a spline library.
      ctx.beginPath()
      ctx.moveTo(first.x, first.y)
      for (let i = 0; i < rest.length - 1; i++) {
        const p = rest[i]!
        const n = rest[i + 1]!
        ctx.quadraticCurveTo(p.x, p.y, (p.x + n.x) / 2, (p.y + n.y) / 2)
      }
      const last = rest[rest.length - 1]!
      ctx.lineTo(last.x, last.y)
      ctx.stroke()
    }
  } else if (op.type === 'text') {
    ctx.fillStyle = op.color
    ctx.font = textFont(op.size)
    ctx.textBaseline = 'top'
    // `top` is the em box's top; the live <textarea> adds half the leading above each line.
    const lead = ((TEXT_LINE_HEIGHT - 1) / 2) * op.size
    op.text.split('\n').forEach((line, i) => ctx.fillText(line, op.at.x, op.at.y + lead + i * op.size * TEXT_LINE_HEIGHT))
  } else if (op.type === 'shape') {
    strokeStyle(ctx, op.color, op.width)
    const r = normalizeRect(op.from, op.to)
    ctx.beginPath()
    if (op.shape === 'rect') {
      ctx.lineJoin = 'miter'
      ctx.rect(r.x, r.y, r.w, r.h)
      ctx.stroke()
    } else if (op.shape === 'ellipse') {
      ctx.ellipse(r.x + r.w / 2, r.y + r.h / 2, r.w / 2, r.h / 2, 0, 0, Math.PI * 2)
      ctx.stroke()
    } else {
      const head = arrowHead(op.from, op.to, op.width)
      ctx.moveTo(op.from.x, op.from.y)
      ctx.lineTo(head.base.x, head.base.y)
      ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(head.tip.x, head.tip.y)
      ctx.lineTo(head.left.x, head.left.y)
      ctx.lineTo(head.right.x, head.right.y)
      ctx.closePath()
      ctx.fill()
    }
  }
  ctx.restore()
}

/** Apply one op. Drawing ops paint onto `canvas` in place and return it; geometric ops
 *  return a new canvas. */
export function applyOp<C extends EditCanvas>(canvas: C, op: ImageOp, make: MakeCanvas<C>): C {
  const size = { w: canvas.width, h: canvas.height }
  const m = opMatrix(size, op)
  if (!m) {
    paint(ctx2d(canvas), op)
    return canvas
  }
  const out = opSize(size, op)
  const next = make(out.w, out.h)
  const ctx = ctx2d(next)
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.setTransform(...m)
  ctx.drawImage(canvas as unknown as CanvasImageSource, 0, 0)
  // The context outlives this op: drawing ops painted onto `next` later must not inherit
  // the rotation or flip.
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  return next
}

/** Replay `ops` over `source` at full resolution. The source is copied first, so a
 *  bitmap (which can't be drawn into) works and is never changed. */
export function renderOps<C extends EditCanvas>(
  source: CanvasImageSource,
  size: Size,
  ops: readonly ImageOp[],
  make: MakeCanvas<C>
): C {
  let canvas = make(size.w, size.h)
  ctx2d(canvas).drawImage(source, 0, 0)
  for (const op of ops) canvas = applyOp(canvas, op, make)
  return canvas
}
