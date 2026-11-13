// View geometry for the PDF viewer: where a PDF point lands on screen at a given zoom and
// rotation, and which zoom "fit width" / "fit page" mean.
//
// The transform replicates pdf.js's PageViewport so the page layout, the annotation overlay
// and the hit tests are pure functions of a page's box — the viewer can lay out and draw
// over a page before (or without) pdf.js handing back its page object, and the maths is
// testable. Everything stored stays in PDF user space (y up, origin at the box's corner),
// which is what pdf-lib draws in on save.

export interface PdfPoint { x: number, y: number }
export interface PdfRect { x: number, y: number, width: number, height: number }
export type Rotation = 0 | 90 | 180 | 270

/** pdf.js's 100%: one PDF point is 96/72 CSS px, so 100% is the printed size. */
export const CSS_UNITS = 96 / 72

/** What the viewer knows about one source page (pdf.js `page.view`, `userUnit`, `rotate`). */
export interface PageGeometry {
  /** The page box `[x1, y1, x2, y2]` in user space (the crop box). */
  view: [number, number, number, number]
  userUnit: number
  /** The page's own /Rotate, clockwise degrees. */
  rotate: number
}

export const LETTER_GEOMETRY: PageGeometry = { view: [0, 0, 612, 792], userUnit: 1, rotate: 0 }

export function normalizeRotation(deg: number): Rotation {
  return ((((Math.round(deg / 90) * 90) % 360) + 360) % 360) as Rotation
}

export interface ViewTransform {
  /** CSS px of the page as shown. */
  width: number
  height: number
  /** CSS px per user-space unit (zoom × CSS_UNITS × userUnit). */
  unit: number
  rotation: Rotation
  toView: (p: PdfPoint) => PdfPoint
  toPdf: (x: number, y: number) => PdfPoint
}

/** The page's transform at `scale` CSS px per point, rotated `rotation` degrees clockwise. */
export function viewTransform(geom: Pick<PageGeometry, 'view' | 'userUnit'>, scale: number, rotation: number): ViewTransform {
  const [x1, y1, x2, y2] = geom.view
  const s = scale * (geom.userUnit || 1)
  const rot = normalizeRotation(rotation)
  const cx = (x1 + x2) / 2
  const cy = (y1 + y2) / 2
  const [a, b, c, d] = rot === 90 ? [0, 1, 1, 0] : rot === 180 ? [-1, 0, 0, 1] : rot === 270 ? [0, -1, -1, 0] : [1, 0, 0, -1]
  let offX: number, offY: number, width: number, height: number
  if (a === 0) {
    offX = Math.abs(cy - y1) * s
    offY = Math.abs(cx - x1) * s
    width = (y2 - y1) * s
    height = (x2 - x1) * s
  } else {
    offX = Math.abs(cx - x1) * s
    offY = Math.abs(cy - y1) * s
    width = (x2 - x1) * s
    height = (y2 - y1) * s
  }
  const m = [a * s, b * s, c * s, d * s, offX - a * s * cx - c * s * cy, offY - b * s * cx - d * s * cy] as const
  const det = m[0] * m[3] - m[1] * m[2]
  return {
    width,
    height,
    unit: s,
    rotation: rot,
    toView: (p) => ({ x: p.x * m[0] + p.y * m[2] + m[4], y: p.x * m[1] + p.y * m[3] + m[5] }),
    toPdf: (x, y) => ({
      x: (x * m[3] - y * m[2] + m[2] * m[5] - m[4] * m[3]) / det,
      y: (-x * m[1] + y * m[0] + m[4] * m[1] - m[5] * m[0]) / det
    })
  }
}

/** The page's size in CSS px without building a transform (layout of pages not yet seen). */
export function pageViewSize(geom: PageGeometry, scale: number, rotation: number): { width: number, height: number } {
  const [x1, y1, x2, y2] = geom.view
  const s = scale * (geom.userUnit || 1)
  const w = Math.abs(x2 - x1) * s
  const h = Math.abs(y2 - y1) * s
  return normalizeRotation(rotation) % 180 === 0 ? { width: w, height: h } : { width: h, height: w }
}

/** A rectangle dragged on screen, as a PDF-space rect (normalized: positive size). */
export function pdfRectFromView(t: ViewTransform, ax: number, ay: number, bx: number, by: number): PdfRect {
  const p = t.toPdf(ax, ay)
  const q = t.toPdf(bx, by)
  return { x: Math.min(p.x, q.x), y: Math.min(p.y, q.y), width: Math.abs(p.x - q.x), height: Math.abs(p.y - q.y) }
}

/** A PDF-space rect as a screen rect (top-left + size) under `t`. */
export function viewRectFromPdf(t: ViewTransform, r: PdfRect): PdfRect {
  const p = t.toView({ x: r.x, y: r.y })
  const q = t.toView({ x: r.x + r.width, y: r.y + r.height })
  return { x: Math.min(p.x, q.x), y: Math.min(p.y, q.y), width: Math.abs(p.x - q.x), height: Math.abs(p.y - q.y) }
}

/** The PDF-space angle (degrees, counter-clockwise) of the screen's left-to-right direction —
 *  what a note typed on a rotated page needs to read upright on that view. */
export function viewBaselineAngle(t: ViewTransform): number {
  const o = t.toPdf(0, 0)
  const e = t.toPdf(1, 0)
  return normalizeAngle(Math.atan2(e.y - o.y, e.x - o.x) * 180 / Math.PI)
}

/** The on-screen angle (degrees, clockwise as SVG rotates) of a PDF-space direction. */
export function screenAngle(t: ViewTransform, pdfAngle: number): number {
  const r = pdfAngle * Math.PI / 180
  const o = t.toView({ x: 0, y: 0 })
  const e = t.toView({ x: Math.cos(r), y: Math.sin(r) })
  return normalizeAngle(Math.atan2(e.y - o.y, e.x - o.x) * 180 / Math.PI)
}

function normalizeAngle(deg: number): number {
  const r = Math.round(deg * 1000) / 1000
  return ((r % 360) + 360) % 360
}

// ── Zoom ─────────────────────────────────────────────────────────────────────

/** 'auto' fits the width of a portrait page (capped near 100% full screen) or the whole of a
 *  landscape one; a number is an explicit zoom (1 = 100%). */
export type ZoomMode = 'auto' | 'width' | 'page' | number

export const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5]
export const MIN_ZOOM = ZOOM_STEPS[0]!
export const MAX_ZOOM = ZOOM_STEPS[ZOOM_STEPS.length - 1]!
const AUTO_MAX = 1.25

export function clampZoom(z: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z))
}

/** The next preset above (dir 1) or below (dir -1) `current`. */
export function stepZoom(current: number, dir: 1 | -1): number {
  if (dir > 0) return ZOOM_STEPS.find((z) => z > current + 1e-3) ?? MAX_ZOOM
  return [...ZOOM_STEPS].reverse().find((z) => z < current - 1e-3) ?? MIN_ZOOM
}

/**
 * The zoom a mode means for a page `page` (CSS px at 100%, as rotated) inside a scroller of
 * `box` CSS px, leaving `gutter` px around it. `capAuto` keeps 'auto' near the printed size
 * full screen; in a small widget box it fills the width instead.
 */
export function resolveZoom(
  mode: ZoomMode,
  page: { width: number, height: number },
  box: { width: number, height: number },
  opts: { gutter?: number, capAuto?: boolean } = {}
): number {
  if (typeof mode === 'number') return clampZoom(mode)
  if (box.width <= 0 || page.width <= 0 || page.height <= 0) return 1
  const gutter = opts.gutter ?? 0
  const byWidth = Math.max(1, box.width - gutter * 2) / page.width
  const byHeight = Math.max(1, box.height - gutter * 2) / page.height
  const wholePage = Math.min(byWidth, byHeight)
  let z: number
  if (mode === 'width') z = byWidth
  else if (mode === 'page') z = wholePage
  else {
    const fit = page.width <= page.height ? byWidth : wholePage
    z = opts.capAuto === false ? fit : Math.min(AUTO_MAX, fit)
  }
  return clampZoom(Math.floor(z * 1000) / 1000)
}
