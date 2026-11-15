// Pure, framework-free layout geometry for the free-canvas dashboard.
//
// Widgets are stored as fractions of the canvas (0..1) so the layout scales
// proportionally with the screen. Everything here works on plain rectangles and
// has no Vue / Nuxt / DOM dependency, so it is unit-testable in isolation — the
// store (useDashboards) projects widgets into these shapes and writes the
// results back.

/** A pixel-space axis-aligned rectangle. */
export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

/** A pixel rectangle tagged with the widget id it belongs to. */
export interface PxRect extends Rect {
  id: string
}

/** Fractional canvas geometry (0..1 on each axis). */
export interface FracGeom {
  fx: number
  fy: number
  fw: number
  fh: number
}

/** Upper bound for drag/resize/cascade on a scroll-enabled axis (fractions still
 *  use the live viewport as their unit, so this is a generous pixel ceiling). */
export const SCROLL_AXIS_MAX = 1_000_000

/** Pixel size of the scrollable content layer: at least the viewport, growing on
 *  enabled axes when widgets extend past the initial bounds. */
export function contentExtents(
  items: FracGeom[],
  viewport: Bounds,
  opts: { allowX?: boolean; allowY?: boolean }
): Bounds {
  let w = viewport.w
  let h = viewport.h
  if (opts.allowX || opts.allowY) {
    for (const it of items) {
      if (opts.allowX) w = Math.max(w, (it.fx + it.fw) * viewport.w)
      if (opts.allowY) h = Math.max(h, (it.fy + it.fh) * viewport.h)
    }
  }
  return { w, h }
}

/** Screen bounds passed to the cascade resize engine for a dashboard. */
export function resizeScreenBounds(
  viewport: Bounds,
  opts: { allowX?: boolean; allowY?: boolean }
): Bounds {
  return {
    w: opts.allowX ? SCROLL_AXIS_MAX : viewport.w,
    h: opts.allowY ? SCROLL_AXIS_MAX : viewport.h
  }
}

/** Minimal mutable widget shape the placement helpers need. */
export interface LayoutItem extends FracGeom {}

/** Pixel size of the visible canvas. */
export interface Bounds {
  w: number
  h: number
}

// Preferred / minimum widget sizes, in pixels, converted to fractions against
// the live canvas when a widget is created.
export const DEFAULT_PX = { w: 280, h: 200 }
export const MIN_PX = { w: 140, h: 100 }

/** Side of a collapsed tile, in px. Sized like an app icon on a home screen —
 *  deliberately below MIN_PX, since a tile isn't a usable widget box. Lives here
 *  rather than in useCanvasBox (which sets the geometry) because the flow layout
 *  has to know a tile stays square instead of stretching to fill its row. */
export const TILE_PX = 92

/** Fraction of the live canvas every brand-new widget aims for (scales with screen). */
export const NEW_WIDGET_FRAC = { w: 0.62, h: 0.65 }
const NEW_WIDGET_MARGIN = 32

/** Pixel size for a new widget — large enough for the empty-state hero on any canvas. */
export function newWidgetPx(b: Bounds): { w: number; h: number } {
  const w = Math.max(MIN_PX.w, Math.round(Math.min(b.w * NEW_WIDGET_FRAC.w, b.w - NEW_WIDGET_MARGIN * 2)))
  const h = Math.max(MIN_PX.h, Math.round(Math.min(b.h * NEW_WIDGET_FRAC.h, b.h - NEW_WIDGET_MARGIN * 2)))
  return { w, h }
}

/** Centered hero geometry for the lone widget on an empty canvas. */
export function heroGeometry(b: Bounds): FracGeom {
  const { w, h } = newWidgetPx(b)
  const x = (b.w - w) / 2
  const y = (b.h - h) / 2
  return { fx: x / b.w, fy: y / b.h, fw: w / b.w, fh: h / b.h }
}

// How many pixels adjacent boxes overlap so their 1px borders merge into a single
// seamless seam instead of reading as a doubled 2px divider. Shared by the drag
// magnet and the cascade resize so both feel identical.
export const BORDER_MERGE_PX = 1

/** Axis-aligned rectangle intersection test (shared by drag/resize/placement). */
export function rectsOverlap(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
}

/** Like {@link rectsOverlap} but tolerant of sub-pixel touching (final guard). */
export function overlapEps(a: PxRect, b: PxRect, eps = 0.5): boolean {
  return a.x < b.x + b.w - eps && a.x + a.w - eps > b.x && a.y < b.y + b.h - eps && a.y + a.h - eps > b.y
}

/** Project fractional widget geometry into pixel rectangles for a given canvas. */
export function toPxRects(widgets: FracGeom[], bounds: Bounds): Rect[] {
  return widgets.map((w) => ({
    x: w.fx * bounds.w,
    y: w.fy * bounds.h,
    w: w.fw * bounds.w,
    h: w.fh * bounds.h
  }))
}

/**
 * True when two ranges share more than the border-merge seam. Adjacent boxes
 * are stored overlapping by {@link BORDER_MERGE_PX}, and that sliver must not
 * count as occupying the same row or column — otherwise Maximize walks through
 * a side-by-side neighbour as if the lane were empty.
 */
function sharesBand(a0: number, a1: number, b0: number, b1: number, seam: number): boolean {
  return Math.min(a1, b1) - Math.max(a0, b0) > seam
}

function expandHorizontal(self: Rect, others: Rect[], canvas: Bounds, merge = BORDER_MERGE_PX): { x: number; w: number } {
  let left = 0
  let right = canvas.w
  const selfRight = self.x + self.w
  const selfBottom = self.y + self.h
  const seam = merge + 0.5
  for (const o of others) {
    if (!sharesBand(self.y, selfBottom, o.y, o.y + o.h, seam)) continue
    const oRight = o.x + o.w
    if (oRight <= self.x + seam) left = Math.max(left, oRight - merge)
    else if (o.x >= selfRight - seam) right = Math.min(right, o.x + merge)
    else {
      // Already overlapping our interior — grow up to the overlap, never through it.
      if (o.x < self.x) left = Math.max(left, Math.min(oRight - merge, self.x))
      if (oRight > selfRight) right = Math.min(right, Math.max(o.x + merge, selfRight))
    }
  }
  left = Math.min(Math.max(0, left), self.x)
  right = Math.max(Math.min(canvas.w, right), selfRight)
  return { x: left, w: right - left }
}

function expandVertical(self: Rect, others: Rect[], canvas: Bounds, merge = BORDER_MERGE_PX): { y: number; h: number } {
  let top = 0
  let bottom = canvas.h
  const selfRight = self.x + self.w
  const selfBottom = self.y + self.h
  const seam = merge + 0.5
  for (const o of others) {
    if (!sharesBand(self.x, selfRight, o.x, o.x + o.w, seam)) continue
    const oBottom = o.y + o.h
    if (oBottom <= self.y + seam) top = Math.max(top, oBottom - merge)
    else if (o.y >= selfBottom - seam) bottom = Math.min(bottom, o.y + merge)
    else {
      if (o.y < self.y) top = Math.max(top, Math.min(oBottom - merge, self.y))
      if (oBottom > selfBottom) bottom = Math.min(bottom, Math.max(o.y + merge, selfBottom))
    }
  }
  top = Math.min(Math.max(0, top), self.y)
  bottom = Math.max(Math.min(canvas.h, bottom), selfBottom)
  return { y: top, h: bottom - top }
}

function interiorOverlap(a: Rect, b: Rect, merge = BORDER_MERGE_PX): boolean {
  return overlapEps({ id: 'a', ...a }, { id: 'b', ...b }, merge + 0.5)
}

/**
 * Grow `self` until it touches a neighbour or the canvas edge — the rectangle
 * Maximize fills. Horizontal-then-vertical and vertical-then-horizontal can
 * land on different cells when a diagonal neighbour is in the way; the larger
 * overlap-free of the two wins. Never shrinks below the current rect, and
 * never walks through a neighbour (including one joined by the 1px merge seam).
 */
export function availableSpaceRect(self: Rect, others: Rect[], canvas: Bounds): Rect {
  const h = expandHorizontal(self, others, canvas)
  const afterH = { x: h.x, y: self.y, w: h.w, h: self.h }
  const vFromH = expandVertical(afterH, others, canvas)
  const hv = { x: h.x, y: vFromH.y, w: h.w, h: vFromH.h }

  const v = expandVertical(self, others, canvas)
  const afterV = { x: self.x, y: v.y, w: self.w, h: v.h }
  const hFromV = expandHorizontal(afterV, others, canvas)
  const vh = { x: hFromV.x, y: v.y, w: hFromV.w, h: v.h }

  const clean = (r: Rect) => !others.some((o) => interiorOverlap(r, o))
  const hvOk = clean(hv)
  const vhOk = clean(vh)
  if (hvOk !== vhOk) return hvOk ? hv : vh
  return hv.w * hv.h >= vh.w * vh.h ? hv : vh
}

/** Scan the canvas for the first pixel position where `size` fits without overlap. */
export function findFreeSlot(rects: Rect[], size: { w: number; h: number }, bounds: Bounds) {
  const margin = 24
  const step = 20
  for (let y = margin; y + size.h <= bounds.h - margin; y += step) {
    for (let x = margin; x + size.w <= bounds.w - margin; x += step) {
      const rect = { x, y, w: size.w, h: size.h }
      if (!rects.some((o) => rectsOverlap(rect, o))) return { x, y }
    }
  }
  return null
}

/**
 * Pick where a new widget should go among `widgets`: prefer a large hero-sized
 * slot, then default, then minimum; if the board is full, make room by splitting the
 * largest widget in half — so placement never fails. Returns the fractional
 * geometry and, in the split case, shrinks the largest widget in place.
 * `avoidTiny` skips the minimum-size fallback (used while the canvas reflows on
 * small screens, where a MIN_PX slot renders as an unusable sliver): splitting
 * the largest widget yields a far better-sized box there.
 */
export function nextSlotGeometry(
  widgets: LayoutItem[],
  b: Bounds,
  opts: { avoidTiny?: boolean } = {}
): FracGeom {
  return freeSlotGeometry(widgets, b, opts) ?? splitLargest(widgets, b)
}

/**
 * The non-destructive half of {@link nextSlotGeometry}: the same hero → default →
 * minimum search, returning null instead of making room when the canvas is full.
 *
 * Split out because "place this without disturbing anything" is a real caller
 * need: {@link adjacentSlotGeometry} asks this first and only reaches for a
 * canvas that grows — or for the make-room split — once it comes back empty.
 */
export function freeSlotGeometry(
  widgets: LayoutItem[],
  b: Bounds,
  opts: { avoidTiny?: boolean } = {}
): FracGeom | null {
  if (!widgets.length) return heroGeometry(b)

  const rects = toPxRects(widgets, b)
  const ideal = newWidgetPx(b)
  const scales = [1, 0.85, 0.7, 0.55]
  for (const scale of scales) {
    const size = {
      w: Math.max(MIN_PX.w, Math.round(ideal.w * scale)),
      h: Math.max(MIN_PX.h, Math.round(ideal.h * scale))
    }
    const slot = findFreeSlot(rects, size, b)
    if (slot) return { fx: slot.x / b.w, fy: slot.y / b.h, fw: size.w / b.w, fh: size.h / b.h }
  }

  let size = { ...DEFAULT_PX }
  let slot = findFreeSlot(rects, size, b)
  if (!slot && !opts.avoidTiny) {
    size = { ...MIN_PX }
    slot = findFreeSlot(rects, size, b)
  }
  if (slot) return { fx: slot.x / b.w, fy: slot.y / b.h, fw: size.w / b.w, fh: size.h / b.h }
  return null
}

/** Make room on a full canvas by halving the biggest widget IN PLACE. */
function splitLargest(widgets: LayoutItem[], b: Bounds): FracGeom {
  let largest = widgets[0]!
  for (const w of widgets) if (w.fw * w.fh > largest.fw * largest.fh) largest = w
  if (largest.fw * b.w >= largest.fh * b.h) {
    const half = largest.fw / 2
    const geom = { fx: largest.fx + half, fy: largest.fy, fw: half, fh: largest.fh }
    largest.fw = half
    return geom
  }
  const half = largest.fh / 2
  const geom = { fx: largest.fx, fy: largest.fy + half, fw: largest.fw, fh: half }
  largest.fh = half
  return geom
}

/** Content-shaped size intents for programmatic widget creation (Copilot), plus
 *  `phone` — the shape a website widget opens at, not offered to the Copilot. */
export type SizePreset = 'hero' | 'wide' | 'tall' | 'card' | 'phone'

// Target canvas fractions per preset: hero = boards/charts that carry a screen,
// wide = tables/timelines, tall = feeds/lists, card = KPIs/notes. For `phone`
// these are the BOUNDING BOX — see PRESET_ASPECT.
const PRESET_FRACS: Record<SizePreset, { w: number; h: number }> = {
  hero: { w: 0.6, h: 0.62 },
  wide: { w: 0.58, h: 0.4 },
  tall: { w: 0.3, h: 0.62 },
  card: { w: 0.28, h: 0.32 },
  phone: { w: 0.3, h: 0.66 }
}

/**
 * Presets that are a SHAPE rather than a pair of viewport fractions. A handset is
 * tall and narrow whatever it is sitting on, so fractions alone can't express
 * one: the same 0.3 × 0.66 is a squat rectangle on a laptop and a sliver on a
 * portrait monitor. The fractions bound the box, this aspect draws the phone
 * inside it — the whole HANDSET body (bezel, status line, nav chin around a
 * 9:20 screen; see ~/utils/phones/letterbox), not the screen alone.
 */
const PRESET_ASPECT: Partial<Record<SizePreset, number>> = { phone: 260 / 617 }

/** The aspect (w/h) a shaped preset is drawn at, or null for the fraction-only ones. */
export function presetAspect(preset: SizePreset): number | null {
  return PRESET_ASPECT[preset] ?? null
}

/**
 * A handset at life size on a desktop screen: a ~6.2" 9:20 screen (the Pixel 8
 * profile) at 96 CSS px per inch, plus its bezel, status line and nav chin. The
 * size a Phone element's BODY (below the header) is reshaped to when it is
 * created, shrunk only when the canvas cannot take it.
 */
export const PHONE_REAL_PX = { w: 260, h: 617 } as const

/**
 * Fit the preset's aspect-locked rectangle inside `size`, height first, falling
 * back to width when the box is too narrow to take it.
 *
 * Never returns anything LARGER, on either axis — that is what lets it be applied
 * to a slot that has already been collision-checked at the unshaped size: the
 * shape is a subset of a rectangle that was known to be free, so it stays free.
 * Identity for every preset without an aspect.
 */
export function shapeSize(preset: SizePreset, size: { w: number; h: number }): { w: number; h: number } {
  const aspect = PRESET_ASPECT[preset]
  if (!aspect) return size
  const w = Math.round(size.h * aspect)
  return w <= size.w ? { w, h: size.h } : { w: size.w, h: Math.round(size.w / aspect) }
}

/** {@link shapeSize} for a geometry the placement ladder already resolved: same
 *  top-left corner, the preset's shape inside the rect it was given. Idempotent. */
function shapeGeom(preset: SizePreset, g: FracGeom, b: Bounds): FracGeom {
  if (!PRESET_ASPECT[preset]) return g
  const size = shapeSize(preset, { w: g.fw * b.w, h: g.fh * b.h })
  return { fx: g.fx, fy: g.fy, fw: size.w / b.w, fh: size.h / b.h }
}

/**
 * Like {@link nextSlotGeometry} but aiming for a content-shaped preset size
 * instead of the one-size hero default. Shrinks in steps to fit a crowded
 * canvas and falls back to nextSlotGeometry (which never fails) when no slot
 * takes the preset's shape.
 */
export function presetSlotGeometry(
  widgets: LayoutItem[],
  b: Bounds,
  preset: SizePreset,
  opts: { avoidTiny?: boolean } = {}
): FracGeom {
  const target = PRESET_FRACS[preset]
  const ideal = { w: Math.round(b.w * target.w), h: Math.round(b.h * target.h) }
  if (!widgets.length) {
    const margin = 24
    const size = shapeSize(preset, ideal)
    return { fx: margin / b.w, fy: margin / b.h, fw: size.w / b.w, fh: size.h / b.h }
  }
  const rects = toPxRects(widgets, b)
  for (const scale of [1, 0.85, 0.7]) {
    const size = shapeSize(preset, {
      w: Math.max(MIN_PX.w, Math.round(ideal.w * scale)),
      h: Math.max(MIN_PX.h, Math.round(ideal.h * scale))
    })
    const slot = findFreeSlot(rects, size, b)
    if (slot) return { fx: slot.x / b.w, fy: slot.y / b.h, fw: size.w / b.w, fh: size.h / b.h }
  }
  return shapeGeom(preset, nextSlotGeometry(widgets, b, opts), b)
}

/** Gap left between a widget and the child slot placed beside it. */
const ADJACENT_GAP_PX = 12
/** Keep an adjacent slot off the canvas edge, matching findFreeSlot's margin. */
const ADJACENT_MARGIN_PX = 24

/**
 * A slot for a widget that is semantically a CHILD of `anchor` — the website
 * widget a link inside `anchor` just opened. Tries right, below, left, above
 * (edge-aligned to the anchor, clamped into bounds) and takes the first candidate
 * that overlaps nothing, so the new box lands next to what produced it instead of
 * wherever the raster scan happens to reach first.
 *
 * Falls back to the ordinary preset search, then to any free slot. Placement
 * never fails: on a full canvas `grow` decides HOW room appears — a screen with a
 * scroll axis enabled gets a bigger content layer ({@link grownSlotGeometry}),
 * one without has its largest widget halved. Only that last branch ever touches a
 * box that is already on the canvas.
 */
export function adjacentSlotGeometry(
  anchor: FracGeom | null,
  widgets: LayoutItem[],
  b: Bounds,
  preset: SizePreset,
  opts: { avoidTiny?: boolean; grow?: { x?: boolean; y?: boolean } } = {}
): FracGeom {
  const target = PRESET_FRACS[preset]
  const rects = toPxRects(widgets, b)
  const maxW = b.w - ADJACENT_MARGIN_PX * 2
  const maxH = b.h - ADJACENT_MARGIN_PX * 2

  if (anchor && maxW >= MIN_PX.w && maxH >= MIN_PX.h) {
    const a = { x: anchor.fx * b.w, y: anchor.fy * b.h, w: anchor.fw * b.w, h: anchor.fh * b.h }
    for (const scale of [1, 0.85, 0.7]) {
      const size = shapeSize(preset, {
        w: Math.min(maxW, Math.max(MIN_PX.w, Math.round(b.w * target.w * scale))),
        h: Math.min(maxH, Math.max(MIN_PX.h, Math.round(b.h * target.h * scale)))
      })
      const candidates = [
        { x: a.x + a.w + ADJACENT_GAP_PX, y: a.y },
        { x: a.x, y: a.y + a.h + ADJACENT_GAP_PX },
        { x: a.x - ADJACENT_GAP_PX - size.w, y: a.y },
        { x: a.x, y: a.y - ADJACENT_GAP_PX - size.h }
      ]
      for (const c of candidates) {
        const x = Math.min(Math.max(c.x, ADJACENT_MARGIN_PX), b.w - ADJACENT_MARGIN_PX - size.w)
        const y = Math.min(Math.max(c.y, ADJACENT_MARGIN_PX), b.h - ADJACENT_MARGIN_PX - size.h)
        const rect = { x, y, w: size.w, h: size.h }
        if (!rects.some((o) => rectsOverlap(rect, o))) {
          return { fx: x / b.w, fy: y / b.h, fw: size.w / b.w, fh: size.h / b.h }
        }
      }
    }
  }

  if (widgets.length) {
    const ideal = { w: Math.round(b.w * target.w), h: Math.round(b.h * target.h) }
    for (const scale of [1, 0.85, 0.7]) {
      const size = shapeSize(preset, {
        w: Math.max(MIN_PX.w, Math.round(ideal.w * scale)),
        h: Math.max(MIN_PX.h, Math.round(ideal.h * scale))
      })
      const slot = findFreeSlot(rects, size, b)
      if (slot) return { fx: slot.x / b.w, fy: slot.y / b.h, fw: size.w / b.w, fh: size.h / b.h }
    }
  }

  // The last three rungs answer with a rect rather than a shape — any free slot,
  // a grown canvas, half of the biggest box — so the preset's shape is drawn
  // inside whatever they hand back, in the same corner. Shrinking is always safe;
  // the slot was already checked at the larger size.
  const free = freeSlotGeometry(widgets, b, opts)
  if (free) return shapeGeom(preset, free, b)
  return shapeGeom(preset, opts.grow?.x || opts.grow?.y
    ? grownSlotGeometry(anchor, widgets, b, preset, opts.grow)
    : splitLargest(widgets, b), b)
}

/** How many viewports deep the scan below looks for an existing gap before it
 *  gives up and simply appends past the end. A box dragged far out on a
 *  scroll-enabled screen can put the content extent thousands of pixels away, and
 *  appending is a perfectly good answer for anything past this — so the cap costs
 *  nothing but bounds the raster scan. */
const SCROLL_SCAN_SCREENS = 8

/**
 * A slot on a canvas that is allowed to SCROLL.
 *
 * The viewport is full, but this screen has a scroll axis enabled, so "no room"
 * isn't a thing here: the content layer is sized from the widget extents
 * (see {@link contentExtents}), so a box placed past the fold simply makes the
 * canvas bigger. Nothing already placed is moved or resized.
 *
 * Looks through the space that already exists past the fold first — a screen
 * scrolled deep usually has gaps in it, and using one beats making the user
 * scroll further — and only then appends past the last thing on the canvas.
 * Vertical wins when both axes are enabled: a canvas that grows downward is the
 * one people expect to read. The cross axis is aligned to the anchor, so a child
 * still lands in its parent's column (or row).
 */
export function grownSlotGeometry(
  anchor: FracGeom | null,
  widgets: LayoutItem[],
  b: Bounds,
  preset: SizePreset,
  grow: { x?: boolean; y?: boolean }
): FracGeom {
  const target = PRESET_FRACS[preset]
  // Sized against the VIEWPORT, not the grown content: a website widget on a
  // canvas ten screens deep should still be the size of a website widget.
  const size = shapeSize(preset, {
    w: Math.max(MIN_PX.w, Math.min(Math.round(b.w * target.w), b.w - ADJACENT_MARGIN_PX * 2)),
    h: Math.max(MIN_PX.h, Math.min(Math.round(b.h * target.h), b.h - ADJACENT_MARGIN_PX * 2))
  })
  const rects = toPxRects(widgets, b)
  const content = contentExtents(widgets, b, { allowX: grow.x, allowY: grow.y })
  const slot = findFreeSlot(rects, size, {
    w: Math.min(content.w, b.w * SCROLL_SCAN_SCREENS),
    h: Math.min(content.h, b.h * SCROLL_SCAN_SCREENS)
  })
  if (slot) return { fx: slot.x / b.w, fy: slot.y / b.h, fw: size.w / b.w, fh: size.h / b.h }

  const clamp = (v: number, hi: number) =>
    Math.min(Math.max(v, ADJACENT_MARGIN_PX), Math.max(ADJACENT_MARGIN_PX, hi))
  let end = 0
  if (grow.y) {
    for (const w of widgets) end = Math.max(end, (w.fy + w.fh) * b.h)
    const x = clamp(anchor ? anchor.fx * b.w : ADJACENT_MARGIN_PX, content.w - ADJACENT_MARGIN_PX - size.w)
    return { fx: x / b.w, fy: (end + ADJACENT_GAP_PX) / b.h, fw: size.w / b.w, fh: size.h / b.h }
  }
  for (const w of widgets) end = Math.max(end, (w.fx + w.fw) * b.w)
  const y = clamp(anchor ? anchor.fy * b.h : ADJACENT_MARGIN_PX, content.h - ADJACENT_MARGIN_PX - size.h)
  return { fx: (end + ADJACENT_GAP_PX) / b.w, fy: y / b.h, fw: size.w / b.w, fh: size.h / b.h }
}

/**
 * Lay `count` group members out as a proportional grid, returning each tile's
 * geometry as fractions of the GROUP'S content area (0..1) — independent of any
 * pixel size, so it works for an arbitrarily small group box (unlike
 * {@link nextSlotGeometry}, whose absolute min/default sizes don't fit a small
 * group). Row-major; a short final row is left-aligned.
 */
export function tileMembers(count: number): FracGeom[] {
  if (count <= 0) return []
  const cols = Math.ceil(Math.sqrt(count))
  const rows = Math.ceil(count / cols)
  const fw = 1 / cols
  const fh = 1 / rows
  const out: FracGeom[] = []
  for (let i = 0; i < count; i++) {
    out.push({ fx: (i % cols) * fw, fy: Math.floor(i / cols) * fh, fw, fh })
  }
  return out
}

/**
 * Expand a set of (content-relative, 0..1) member rectangles so they COVER the
 * whole box with no gaps, preserving their arrangement: each side grows to the
 * midpoint of the gap to its nearest overlapping neighbour, or to the box edge
 * when there's none. Adjacent members meet exactly (both reach the midpoint), so
 * a clean grid fills perfectly and irregular layouts get a sensible best-effort.
 */
export function fillGaps(rects: FracGeom[]): FracGeom[] {
  const eps = 1e-4
  const R = rects.map((r) => ({ l: r.fx, t: r.fy, r: r.fx + r.fw, b: r.fy + r.fh }))
  const vOverlap = (i: number, j: number) => R[i]!.t < R[j]!.b - eps && R[i]!.b > R[j]!.t + eps
  const hOverlap = (i: number, j: number) => R[i]!.l < R[j]!.r - eps && R[i]!.r > R[j]!.l + eps
  return rects.map((_, i) => {
    const a = R[i]!
    let nl = 0
    let nr = 1
    let nt = 0
    let nb = 1
    for (let j = 0; j < R.length; j++) {
      if (j === i) continue
      const o = R[j]!
      if (vOverlap(i, j)) {
        if (o.r <= a.l + eps) nl = Math.max(nl, (a.l + o.r) / 2)
        if (o.l >= a.r - eps) nr = Math.min(nr, (a.r + o.l) / 2)
      }
      if (hOverlap(i, j)) {
        if (o.b <= a.t + eps) nt = Math.max(nt, (a.t + o.b) / 2)
        if (o.t >= a.b - eps) nb = Math.min(nb, (a.b + o.t) / 2)
      }
    }
    // Never invert (pathological overlapping inputs): fall back to the original.
    if (nr <= nl) {
      nl = a.l
      nr = a.r
    }
    if (nb <= nt) {
      nt = a.t
      nb = a.b
    }
    return { fx: nl, fy: nt, fw: nr - nl, fh: nb - nt }
  })
}

/** Fractional geometry for a copy dropped at canvas pixel point `at`. */
export function dropGeometry(at: { x: number; y: number }, b: Bounds, size?: { w: number; h: number }): FracGeom {
  const w = size?.w ?? DEFAULT_PX.w
  const h = size?.h ?? DEFAULT_PX.h
  const x = Math.max(0, Math.min(at.x - w / 2, b.w - w))
  const y = Math.max(0, Math.min(at.y - h / 2, b.h - h))
  return { fx: x / b.w, fy: y / b.h, fw: w / b.w, fh: h / b.h }
}

// ---------------------------------------------------------------------------
// Cascade resize engine
//
// Resizing widget A (top-left fixed, bottom-right handle) pushes the chain of
// widgets its growing edges run into. Each pushed widget shrinks (far edge
// fixed); once at minimum size it is displaced, pushing whatever IT touches —
// the push cascades until it hits the screen edge, at which point A is capped.
// The right and bottom edges are solved independently then merged.
// ---------------------------------------------------------------------------

export function cascadeResize(
  rects: PxRect[],
  id: string,
  desiredW: number,
  desiredH: number,
  screen: Bounds,
  // Overlap each pushed/glued neighbour onto its pusher by this many pixels so the
  // borders merge (the drag magnet's behaviour). 0 = exact adjacency.
  merge = 0
): Map<string, PxRect> | null {
  const orig = new Map(rects.map((r) => [r.id, { ...r }]))
  const A = orig.get(id)
  if (!A) return null
  const ax = A.x
  const ay = A.y
  // Capture A's original dimensions so the closures below don't re-read `A`
  // (TypeScript can't narrow a captured binding inside nested functions).
  const aW = A.w
  const aH = A.h
  const newW = Math.max(MIN_PX.w, Math.min(desiredW, screen.w - ax))
  const newH = Math.max(MIN_PX.h, Math.min(desiredH, screen.h - ay))

  // Adjacent boxes are stored overlapping by the border-merge seam (the drag
  // magnet snaps a neighbour's edge 1px INSIDE its pusher). That seam must NOT
  // count as sharing the perpendicular axis, or a purely vertical resize would
  // treat a side-by-side row-mate as a column-mate (and vice versa) and drag it
  // into the wrong cascade — violently collapsing it. So the cross-axis overlap
  // tests below ignore any overlap up to the seam (+ a sub-pixel epsilon for the
  // fractional round-trip). A genuine shared-axis neighbour overlaps by far more.
  const seam = Math.max(merge, BORDER_MERGE_PX) + 0.5
  const spans = (aLo: number, aHi: number, bLo: number, bHi: number) =>
    Math.min(aHi, bHi) - Math.max(aLo, bLo) > seam

  // Resolve the horizontal cascade for a candidate right edge `R`.
  // Returns the resulting rects, or null if a widget is pushed off-screen.
  function resolveRight(R: number): Map<string, PxRect> | null {
    const work = new Map<string, PxRect>([...orig].map(([k, v]) => [k, { ...v }]))
    const a = work.get(id)!
    a.w = R - ax
    // Keep A's ORIGINAL height here: the horizontal cascade must only touch
    // widgets that share A's original rows. Using newH would let a widened-and-
    // taller A catch a pure right-neighbour and push it down in the merge.
    a.h = aH
    const others = [...orig.values()].filter((r) => r.id !== id).sort((p, q) => p.x - q.x)
    const placed: PxRect[] = [a]
    for (const o of others) {
      // A neighbour touching the pusher's edge is GLUED to it (follows both ways,
      // so it grows when the pusher retreats); one with a gap is only pushed.
      let gapMax = o.x
      let glued: number | null = null
      for (const p of placed) {
        const op = orig.get(p.id)!
        if (op.x > o.x + 0.01) continue // p must originate to the left
        const vOverlap = spans(o.y, o.y + o.h, p.y, p.y + p.h)
        if (!vOverlap) continue
        const cand = p.x + p.w
        if (Math.abs(o.x - (op.x + op.w)) < 2) glued = glued === null ? cand : Math.max(glued, cand)
        else if (cand > gapMax) gapMax = cand
      }
      const req0 = glued !== null ? (gapMax > o.x + 0.01 ? Math.max(glued, gapMax) : glued) : gapMax
      const wi = work.get(o.id)!
      if (Math.abs(req0 - o.x) > 0.01) {
        // Overlap the pusher by `merge` so borders merge (magnet). The far edge is
        // fixed, so the width grows by the same 1px and downstream neighbours still
        // read this box's ORIGINAL far edge as their alignment point.
        const req = req0 - merge
        const right = o.x + o.w // far edge fixed
        if (right - req >= MIN_PX.w - 0.01) {
          wi.x = req
          wi.w = right - req // shrink (or grow when glued and req < o.x)
        } else {
          wi.x = req
          wi.w = MIN_PX.w // at minimum: displace
          if (req + MIN_PX.w > screen.w + 0.5) return null
        }
      }
      placed.push(wi)
    }
    return work
  }

  function resolveBottom(B: number): Map<string, PxRect> | null {
    const work = new Map<string, PxRect>([...orig].map(([k, v]) => [k, { ...v }]))
    const a = work.get(id)!
    a.h = B - ay
    // Keep A's ORIGINAL width here (mirror of resolveRight): the vertical cascade
    // must only touch widgets sharing A's original columns, never a right-neighbour.
    a.w = aW
    const others = [...orig.values()].filter((r) => r.id !== id).sort((p, q) => p.y - q.y)
    const placed: PxRect[] = [a]
    for (const o of others) {
      let gapMax = o.y
      let glued: number | null = null
      for (const p of placed) {
        const op = orig.get(p.id)!
        if (op.y > o.y + 0.01) continue
        const hOverlap = spans(o.x, o.x + o.w, p.x, p.x + p.w)
        if (!hOverlap) continue
        const cand = p.y + p.h
        if (Math.abs(o.y - (op.y + op.h)) < 2) glued = glued === null ? cand : Math.max(glued, cand)
        else if (cand > gapMax) gapMax = cand
      }
      const req0 = glued !== null ? (gapMax > o.y + 0.01 ? Math.max(glued, gapMax) : glued) : gapMax
      const wi = work.get(o.id)!
      if (Math.abs(req0 - o.y) > 0.01) {
        // Overlap the pusher by `merge` (mirror of resolveRight) for merged borders.
        const req = req0 - merge
        const bottom = o.y + o.h
        if (bottom - req >= MIN_PX.h - 0.01) {
          wi.y = req
          wi.h = bottom - req
        } else {
          wi.y = req
          wi.h = MIN_PX.h
          if (req + MIN_PX.h > screen.h + 0.5) return null
        }
      }
      placed.push(wi)
    }
    return work
  }

  // Binary-search the furthest feasible edge (feasibility is monotonic).
  function maxFeasible(resolve: (v: number) => Map<string, PxRect> | null, lo: number, hi: number) {
    if (resolve(hi)) return hi
    let l = lo
    let h = hi
    for (let i = 0; i < 22; i++) {
      const mid = (l + h) / 2
      if (resolve(mid)) l = mid
      else h = mid
    }
    return l
  }

  const horiz = resolveRight(maxFeasible(resolveRight, ax + MIN_PX.w, ax + newW))
  const vert = resolveBottom(maxFeasible(resolveBottom, ay + MIN_PX.h, ay + newH))
  if (!horiz || !vert) return null

  // Merge: A takes its width from the horizontal pass, height from the vertical
  // pass; right-pushed widgets from horiz, bottom-pushed widgets from vert.
  const result = new Map<string, PxRect>([...orig].map(([k, v]) => [k, { ...v }]))
  const aRes = result.get(id)!
  aRes.w = horiz.get(id)!.w
  aRes.h = vert.get(id)!.h
  for (const [k, r] of horiz) {
    if (k === id) continue
    const o = orig.get(k)!
    if (Math.abs(r.x - o.x) > 0.01 || Math.abs(r.w - o.w) > 0.01) {
      const rr = result.get(k)!
      rr.x = r.x
      rr.w = r.w
    }
  }
  for (const [k, r] of vert) {
    if (k === id) continue
    const o = orig.get(k)!
    if (Math.abs(r.y - o.y) > 0.01 || Math.abs(r.h - o.h) > 0.01) {
      const rr = result.get(k)!
      rr.y = r.y
      rr.h = r.h
    }
  }

  // Final guard: reject if the layout overlaps anywhere beyond the intentional
  // `merge` seam (a 1px border overlap is by design, a real overlap is a bug).
  const arr = [...result.values()]
  for (let i = 0; i < arr.length; i++) {
    for (let j = i + 1; j < arr.length; j++) {
      if (overlapEps(arr[i]!, arr[j]!, merge + 0.5)) return null
    }
  }
  return result
}

/**
 * Resize from ANY edge/corner with the same cascading push as {@link cascadeResize}
 * (which only grows toward bottom-right). Left/top gestures are handled by mirroring
 * the layout on the moving axes, running the bottom-right cascade in that flipped
 * space, then mirroring the result back — so the far corner stays fixed and
 * neighbours on the moving side get pushed. `desiredW`/`desiredH` are A's target
 * size; `fromLeft`/`fromTop` say which edges are moving.
 */
export function cascadeResizeEdge(
  rects: PxRect[],
  id: string,
  desiredW: number,
  desiredH: number,
  screen: Bounds,
  opts: { fromLeft?: boolean; fromTop?: boolean; merge?: number } = {}
): Map<string, PxRect> | null {
  const { fromLeft = false, fromTop = false, merge = 0 } = opts
  if (!fromLeft && !fromTop) return cascadeResize(rects, id, desiredW, desiredH, screen, merge)

  // Reflect a rect across the flipped axes (its own inverse, so the same call
  // un-mirrors the result).
  const flip = (r: PxRect): PxRect => ({
    id: r.id,
    x: fromLeft ? screen.w - (r.x + r.w) : r.x,
    y: fromTop ? screen.h - (r.y + r.h) : r.y,
    w: r.w,
    h: r.h
  })

  const out = cascadeResize(rects.map(flip), id, desiredW, desiredH, screen, merge)
  if (!out) return null
  const result = new Map<string, PxRect>()
  for (const [k, r] of out) result.set(k, flip(r))
  return result
}

// ---------------------------------------------------------------------------
// Drop resolution (free-canvas arrange)
//
// The canvas drag places a box wherever the pointer lets go — neighbours are not
// walls, so a drop routinely lands on top of something. These two settle that,
// in order of preference:
//
//  - makeRoom: the dropped box KEEPS the spot the user chose and everything it
//    covers is shoved out along the shallower axis of the overlap, the push
//    cascading outward to whatever those boxes now touch. This is what makes
//    "drop it here and the screen rearranges itself" work.
//  - nearestFreeRect: the fallback for a canvas too packed to shove (or one whose
//    only escape route is through a locked box) — only the dropped box moves,
//    to the closest free spot around where it was released.
//
// Both are pure geometry, like the cascade resize above.
// ---------------------------------------------------------------------------

// Relaxation passes for {@link makeRoom}. Each pass separates every overlapping
// pair once; a push that creates a new overlap is resolved by the next pass, so
// this bounds how far a shove may cascade before we call the canvas too full.
const SHOVE_PASSES = 24

// How much longer a `prefer`-axis exit may be and still win. Two same-height
// row-mates overlapping edge-to-edge have near-identical horizontal and vertical
// escapes, and the shorter one is essentially a coin flip — this is what makes
// that coin land on "the row slides over", the direction the drop was already
// travelling, instead of dropping a box out of its row to save a few pixels.
const PREFER_SLACK = 1.6

/**
 * Shove every box out of `id`'s way after a free-canvas drop.
 *
 * `id` (and anything in `immovable` — individually locked boxes) never moves;
 * everything else takes its shortest way out, which is also the one that keeps a
 * row a row and a column a column. `prefer` biases that choice toward the axis the
 * drop was travelling along, so a widget pushed sideways pushes its neighbours
 * sideways too. Pairs settle to exactly the `merge` seam, so shoved neighbours end
 * up magnetised the same way a hand-dragged one does. Returns null when the layout
 * can't be separated — a packed canvas, or two pinned boxes on top of each other —
 * so the caller can fall back to {@link nearestFreeRect}.
 */
export function makeRoom(
  rects: PxRect[],
  id: string,
  screen: Bounds,
  opts: { merge?: number; immovable?: readonly string[]; prefer?: 'x' | 'y' | null } = {}
): Map<string, PxRect> | null {
  const merge = opts.merge ?? BORDER_MERGE_PX
  const work = new Map<string, PxRect>(rects.map((r) => [r.id, { ...r }]))
  if (!work.has(id)) return null
  const pinned = new Set<string>([id, ...(opts.immovable ?? [])])
  const arr = [...work.values()]

  const clamp = (r: PxRect) => {
    r.x = Math.max(0, Math.min(r.x, Math.max(0, screen.w - r.w)))
    r.y = Math.max(0, Math.min(r.y, Math.max(0, screen.h - r.h)))
  }

  for (let pass = 0; pass < SHOVE_PASSES; pass++) {
    let touched = false
    for (let i = 0; i < arr.length; i++) {
      for (let j = i + 1; j < arr.length; j++) {
        const a = arr[i]!
        const b = arr[j]!
        // The four ways out, each the distance the PAIR must separate for `b` to
        // clear `a` on that side (leaving the intentional border seam). Any one of
        // them at zero means they are already apart on that side.
        const exits = [
          { axis: 'x' as const, dist: a.x + a.w - merge - b.x, sign: 1 },
          { axis: 'x' as const, dist: b.x + b.w - merge - a.x, sign: -1 },
          { axis: 'y' as const, dist: a.y + a.h - merge - b.y, sign: 1 },
          { axis: 'y' as const, dist: b.y + b.h - merge - a.y, sign: -1 }
        ]
        if (exits.some((e) => e.dist <= 0.01)) continue
        const aFixed = pinned.has(a.id)
        const bFixed = pinned.has(b.id)
        // Two boxes that both refuse to move can't be separated at all.
        if (aFixed && bFixed) return null
        touched = true

        // A pinned partner absorbs none of the push, so the mover takes all of it;
        // two movable boxes split it and meet in the middle.
        const shareOf = (dist: number, fixed: boolean, otherFixed: boolean) =>
          fixed ? 0 : otherFixed ? dist : dist / 2
        const fits = (r: PxRect, axis: 'x' | 'y', d: number) =>
          axis === 'x'
            ? r.x + d >= -0.01 && r.x + d + r.w <= screen.w + 0.01
            : r.y + d >= -0.01 && r.y + d + r.h <= screen.h + 0.01
        const feasible = (e: (typeof exits)[number]) =>
          (aFixed || fits(a, e.axis, -e.sign * shareOf(e.dist, aFixed, bFixed)))
          && (bFixed || fits(b, e.axis, e.sign * shareOf(e.dist, bFixed, aFixed)))

        // Shortest way out first — least disruptive, and it keeps a row a row and
        // a column a column. Skip an exit that would shove a box off the canvas:
        // clamping there just re-creates the overlap on the next pass. If every
        // exit is blocked, take the shortest anyway and let the pass budget decide
        // whether the canvas is simply too full.
        const ranked = [...exits].sort((p, q) => p.dist - q.dist)
        let exit = ranked.find(feasible) ?? ranked[0]!
        // Near-tie on the drop's own axis? Follow the drop instead of saving a
        // handful of pixels by breaking the row.
        if (opts.prefer && exit.axis !== opts.prefer) {
          const along = ranked.find((e) => e.axis === opts.prefer && feasible(e))
          if (along && along.dist <= exit.dist * PREFER_SLACK) exit = along
        }
        const shareA = shareOf(exit.dist, aFixed, bFixed)
        const shareB = shareOf(exit.dist, bFixed, aFixed)
        if (exit.axis === 'x') {
          a.x -= exit.sign * shareA
          b.x += exit.sign * shareB
        } else {
          a.y -= exit.sign * shareA
          b.y += exit.sign * shareB
        }
        if (!aFixed) clamp(a)
        if (!bFixed) clamp(b)
      }
    }
    if (!touched) return work
  }

  // Ran out of passes: accept it only if the last one happened to land clean.
  for (let i = 0; i < arr.length; i++) {
    for (let j = i + 1; j < arr.length; j++) {
      if (overlapEps(arr[i]!, arr[j]!, merge + 0.5)) return null
    }
  }
  return work
}

// Search resolution / reach for {@link nearestFreeRect}: rings of `step` pixels,
// bounded so a scrollable axis (SCROLL_AXIS_MAX) can't turn the scan into a hang.
const FREE_SCAN_STEP = 12
const FREE_SCAN_RINGS = 160

/**
 * The closest overlap-free position for ONE box, searched in growing rings around
 * where it currently sits. Used when {@link makeRoom} gives up: the drop still
 * lands near where the user aimed, but the rest of the screen stays put.
 * Returns null when even that fails (nowhere on the canvas fits the box).
 */
export function nearestFreeRect(
  rects: PxRect[],
  id: string,
  screen: Bounds,
  opts: { merge?: number; step?: number } = {}
): PxRect | null {
  const merge = opts.merge ?? BORDER_MERGE_PX
  const step = opts.step ?? FREE_SCAN_STEP
  const self = rects.find((r) => r.id === id)
  if (!self) return null
  const others = rects.filter((r) => r.id !== id)
  const maxX = Math.max(0, screen.w - self.w)
  const maxY = Math.max(0, screen.h - self.h)
  const free = (x: number, y: number) =>
    !others.some((o) => overlapEps({ ...self, x, y }, o, merge + 0.5))

  if (free(self.x, self.y)) return { ...self }
  for (let ring = 1; ring <= FREE_SCAN_RINGS; ring++) {
    for (let dy = -ring; dy <= ring; dy++) {
      for (let dx = -ring; dx <= ring; dx++) {
        // Perimeter of this ring only — the interior was covered by earlier ones.
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue
        const x = Math.min(Math.max(0, self.x + dx * step), maxX)
        const y = Math.min(Math.max(0, self.y + dy * step), maxY)
        if (free(x, y)) return { ...self, x, y }
      }
    }
  }
  return null
}

// ---------------------------------------------------------------------------
// Flex-wrap reflow (small-screen layout)
//
// When the canvas is too narrow to keep every widget above the user's minimum
// widget width, the free canvas gives way to a CSS-flexbox-style reflow: boxes
// are laid out in reading order (top→bottom, left→right by their canvas
// position), left-aligned, and WRAP onto a new row when the next box can't keep
// its minimum width. Every box is at least `minW` wide; a row's leftover width is
// distributed to its boxes in proportion to their fractional width, so the
// relative sizing designed on the canvas is preserved. Rows stretch to their
// tallest box (like `align-items: stretch`). This is a pure function so it stays
// unit-testable and DOM-free, mirroring cascadeResize; DashboardCanvas feeds it
// the live canvas size + the setting and hands each box its computed rect.
//
// The flow is also where a phone's OWN layout lives. Rearranging or resizing a
// box on a phone must not rewrite the canvas geometry a desktop renders from, so
// both phone-side edits land in dedicated overrides only this engine reads: the
// stack order (`opts.order`, from Dashboard.mobileOrder) and the per-box height
// (`FlowItem.mobileFh`). Everything else — widths, wrapping, row stretch — is
// still derived from the desktop fractions, which is what keeps a screen built on
// a big screen recognisable on a small one.
// ---------------------------------------------------------------------------

/** An item to reflow: fractional canvas geometry tagged with its box id. */
export interface FlowItem extends FracGeom {
  id: string
  /** Phone-layout height override, a fraction of {@link flowRefHeight}. When set
   *  it replaces `fh` for the flow layout ONLY — the canvas fraction the desktop
   *  renders from is left untouched, so resizing a box on a phone never rewrites
   *  the layout its author designed on a big screen. */
  mobileFh?: number
  /** Collapsed to an app-icon square. A tile keeps {@link TILE_PX} on both axes
   *  and takes no share of a row's leftover width, so tiles pack into a grid the
   *  way home-screen icons do instead of each stretching across the phone. */
  tiled?: boolean
  collapsed?: boolean
}

/** Result of {@link computeFlowLayout}: pixel rects by id + total content height. */
export interface FlowLayout {
  rects: Map<string, Rect>
  height: number
}

/** Height reference for turning a box's fractional height into reflow pixels:
 *  the live viewport height, floored so boxes never collapse on a short
 *  viewport (a phone in landscape is barely 350px tall). Shared by the flow
 *  layout and the reflow height-resize gesture so a committed height
 *  round-trips to the exact size the user dragged to. */
export function flowRefHeight(canvasH: number): number {
  return Math.max(canvasH, 420)
}

/**
 * Should this canvas render as a wrapping stack instead of the free layout?
 *
 * Two independent reasons, and the device one is not overridable:
 *  - a PHONE, always. Screens are overwhelmingly authored on a desktop, and
 *    projecting one onto a handset as a free canvas gives a grid of slivers with
 *    nowhere to scroll. `minWidth` is a preference about comfortable sizing; on a
 *    phone there is no arrangement of the free canvas that works, so turning the
 *    preference off disables the width rule below, not this one.
 *  - a canvas too narrow to keep every box at `minWidth`. Bounded to genuinely
 *    narrow viewports (under two minimum columns): on a wide canvas a deliberate
 *    shrink — minimize, a manual resize — has to stay put, or the flow stretches
 *    the lone small box back across its row and minimize looks broken.
 */
export function shouldReflow(opts: {
  canvasW: number
  minWidth: number
  isPhone: boolean
  items: readonly FracGeom[]
}): boolean {
  if (opts.canvasW <= 0) return false
  if (opts.isPhone) return true
  if (opts.minWidth <= 0) return false
  if (opts.canvasW >= opts.minWidth * 2) return false
  return opts.items.some((it) => it.fw * opts.canvasW < opts.minWidth)
}

/** The height a box occupies in the flow: its phone override when it has one,
 *  else the canvas fraction, as a fraction of {@link flowRefHeight}. */
export function flowItemFh(it: FlowItem): number {
  return typeof it.mobileFh === 'number' && it.mobileFh > 0 ? it.mobileFh : it.fh
}

/** Reading order for the flow: band rows by fy (10% of canvas height) so boxes on
 *  roughly the same row read left→right, then break ties by fx. */
function readingOrder<T extends FracGeom>(a: T, b: T): number {
  const band = 0.1
  const ra = Math.round(a.fy / band)
  const rb = Math.round(b.fy / band)
  return ra !== rb ? ra - rb : a.fx - b.fx
}

/**
 * Stack order for the flow layout. Without a saved phone arrangement this is
 * plain reading order (so a screen built on a desktop reads top-to-bottom the
 * way it looks there). With one, the ids the user actually arranged on a phone
 * keep their saved slots and anything they haven't seen yet — a box added later,
 * or on another device — follows in reading order rather than jumping to the top.
 */
export function orderFlowItems<T extends FracGeom & { id: string }>(
  items: T[],
  order?: readonly string[] | null
): T[] {
  const reading = [...items].sort(readingOrder)
  if (!order?.length) return reading
  const rank = new Map<string, number>()
  order.forEach((id, i) => {
    if (!rank.has(id)) rank.set(id, i)
  })
  const pinned = reading
    .filter((it) => rank.has(it.id))
    .sort((a, b) => rank.get(a.id)! - rank.get(b.id)!)
  const rest = reading.filter((it) => !rank.has(it.id))
  return [...pinned, ...rest]
}

export function computeFlowLayout(
  items: FlowItem[],
  canvasW: number,
  minW: number,
  opts: { canvasH?: number; gap?: number; order?: readonly string[] | null } = {}
): FlowLayout {
  const gap = opts.gap ?? 12
  // Per-box heights are additionally floored to MIN_PX.h (see flowRefHeight).
  const refH = flowRefHeight(opts.canvasH ?? 0)
  const rects = new Map<string, Rect>()
  if (!items.length || canvasW <= 0 || minW <= 0) return { rects, height: 0 }

  const ordered = orderFlowItems(items, opts.order)

  // flex-basis: a box's natural width, floored to the minimum and capped to the
  // canvas (a lone box wider than the canvas fills it). A TILE opts out of the
  // floor: it is an icon, not a box, and stretching it to the minimum widget
  // width — then across the whole row — is what made a parked widget on a phone
  // look like a full-width empty card instead of something you parked.
  const baseW = (it: FlowItem) =>
    it.tiled ? Math.min(TILE_PX, canvasW) : Math.min(Math.max(it.fw * canvasW, minW), canvasW)

  // Greedily pack boxes into rows: start a new row when the next box's base width
  // (plus the gap) would push the row past the canvas.
  const rows: FlowItem[][] = []
  let row: FlowItem[] = []
  let used = 0
  for (const it of ordered) {
    const b = baseW(it)
    if (row.length && used + gap + b > canvasW + 0.5) {
      rows.push(row)
      row = [it]
      used = b
    } else {
      used = row.length ? used + gap + b : b
      row.push(it)
    }
  }
  if (row.length) rows.push(row)

  // Resolve each row: grow every box to fill the row (leftover width shared by
  // fractional-width weight → wider boxes stay wider), then stretch all boxes to
  // the row's tallest natural height.
  //
  // Tiles sit out both steps. They take no share of the leftover width and keep
  // their square height rather than stretching to the row — a row of them reads
  // as a grid of icons, left-aligned, with the rest of the row simply empty. A
  // row's height is therefore driven by its real boxes; a row of nothing but
  // tiles is one tile tall.
  let y = 0
  for (const r of rows) {
    const bases = r.map(baseW)
    const totalBase = bases.reduce((s, v) => s + v, 0) + gap * (r.length - 1)
    const extra = Math.max(0, canvasW - totalBase)
    const grown = r.filter((it) => !it.tiled)
    const weightSum = grown.reduce((s, it) => s + it.fw, 0) || grown.length
    // A canvas narrower than one tile is the only case where a tile gives ground.
    const tileSide = Math.min(TILE_PX, canvasW)
    const rowH = Math.max(
      grown.length ? Math.max(...grown.map((it) => it.collapsed ? 34 : Math.max(flowItemFh(it) * refH, MIN_PX.h))) : 0,
      r.some((it) => it.tiled) ? tileSide : 0
    )
    let x = 0
    r.forEach((it, i) => {
      if (it.tiled) {
        rects.set(it.id, { x, y, w: tileSide, h: tileSide })
        x += tileSide + gap
        return
      }
      const weight = it.fw || 1 / grown.length
      const w = Math.min(bases[i]! + (extra * weight) / weightSum, canvasW)
      rects.set(it.id, { x, y, w, h: it.collapsed ? 34 : rowH })
      x += w + gap
    })
    y += rowH + gap
  }
  return { rects, height: Math.max(0, y - gap) }
}
