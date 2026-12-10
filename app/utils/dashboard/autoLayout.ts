// One-shot "make this screen beautiful" arrangements for the free canvas.
//
// Pure geometry, like layout.ts — no Vue / Nuxt / DOM — so it is unit-testable in
// isolation. The store (useDashboards) projects its canvas-level boxes in, gets a
// complete arrangement back, and writes it in a single undo step.
//
// Every style returns a GAPLESS, full-bleed tiling: the available region is
// covered edge to edge with no holes and no overlaps beyond the 1px border-merge
// seam the drag magnet already uses, so an arranged screen reads as a designed
// dashboard instead of a pile of floating cards.
//
// Two invariants make the result feel like a tidy rather than a shuffle:
//  - boxes keep their READING ORDER (top→bottom, left→right), so a widget stays
//    roughly where its owner put it;
//  - boxes keep their RELATIVE SHAPE — 'auto' sizes each row by the boxes' own
//    aspect ratios, so what was big stays big.
//
// Individually locked boxes are never touched: they become obstacles, and
// everything else is packed into the largest empty rectangle they leave behind.

import { BORDER_MERGE_PX, MIN_PX, TILE_PX, type Bounds, type FracGeom } from '~/utils/dashboard/layout'

/** A canvas-level box (free widget, group, or board element) as the arranger sees it. */
export interface LayoutBox extends FracGeom {
  id: string
  /** Locked boxes keep their exact geometry and act as obstacles. */
  locked?: boolean
  /** Hidden boxes still hold a slot (so unhiding never overlaps) but sink to the
   *  end of the reading order, so they never punch a hole mid-arrangement. */
  hidden?: boolean
}

/** A box's new canvas-fraction geometry. */
export interface PlacedBox extends FracGeom {
  id: string
}

export type LayoutStyle = 'auto' | 'grid' | 'focus' | 'columns' | 'rows'

/** Catalogue for the toolbar menu: order, i18n leaf key and icon per style. */
export const LAYOUT_STYLES: { style: LayoutStyle; labelKey: string; icon: string }[] = [
  { style: 'auto', labelKey: 'auto', icon: 'i-lucide-layout-dashboard' },
  { style: 'grid', labelKey: 'grid', icon: 'i-lucide-grid-2x2' },
  { style: 'focus', labelKey: 'focus', icon: 'i-lucide-panel-left' },
  { style: 'columns', labelKey: 'columns', icon: 'i-lucide-columns-3' },
  { style: 'rows', labelKey: 'rows', icon: 'i-lucide-rows-3' }
]

/** A rectangular slice of the canvas, in canvas fractions. */
export type Region = FracGeom

/** The canvas at 100% zoom: fractions are relative to the unzoomed viewport. */
export const FULL_FRAME: Region = { fx: 0, fy: 0, fw: 1, fh: 1 }

/**
 * The canvas a screen shows at canvas zoom `zoom`, in fractions.
 *
 * Zoom is a pure view transform (see ~/utils/dashboard/zoom): at 50% the scaled
 * layer covers TWICE the unzoomed viewport on each axis, so the four corners the
 * user sees are at 0 and 2, not 0 and 1 — and at 200% they are at 0 and 0.5.
 * Composing into FULL_FRAME regardless is what packed an arrangement into the
 * top-left quarter of a zoomed-out screen (or off the edges of a zoomed-in one).
 */
/** Room between a board and the widgets composed beside it. */
const BOARD_GAP = 0.04

/**
 * Is this board content a board in its own right — a diagram, a map, a research board —
 * rather than a few annotations among the widgets? Anything with a frame or a line in
 * it, or more than a handful of pieces. A board like that is never re-tiled: its
 * positions ARE its meaning.
 */
export function isStandingBoard(els: ReadonlyArray<{ kind: string }>): boolean {
  return els.some((e) => e.kind === 'frame' || e.kind === 'line' || e.kind === 'arrow') || els.length > 4
}

/**
 * Where the widgets of a screen that also has a standing board are composed: the usual
 * `frame` when it's clear of the board, else a frame the same size just right of it —
 * so the widgets get their own area and the board keeps its own. `beside` says which.
 */
export function frameBesideBoard(frame: Region, board: ReadonlyArray<{ fx: number; fy: number; fw: number; fh: number }>): { frame: Region; beside: boolean } {
  if (!board.length) return { frame, beside: false }
  const x0 = Math.min(...board.map((e) => e.fx))
  const y0 = Math.min(...board.map((e) => e.fy))
  const x1 = Math.max(...board.map((e) => e.fx + e.fw))
  const y1 = Math.max(...board.map((e) => e.fy + e.fh))
  const clear = frame.fx >= x1 || frame.fx + frame.fw <= x0 || frame.fy >= y1 || frame.fy + frame.fh <= y0
  return clear ? { frame, beside: false } : { frame: { ...frame, fx: x1 + BOARD_GAP, fy: Math.max(0, y0) }, beside: true }
}

export function zoomFrame(zoom: number): Region {
  const z = Number.isFinite(zoom) && zoom > 0 ? zoom : 1
  return { fx: 0, fy: 0, fw: 1 / z, fh: 1 / z }
}

// A box's shape is preserved only inside this aspect band: one extreme box would
// otherwise squash every one of its row-mates.
const MIN_ASPECT = 0.4
const MAX_ASPECT = 3.2
// Target cell shape for the uniform grid — slightly landscape reads best.
const GRID_TILE_ASPECT = 1.35
// Share of the region's long axis the hero takes in the 'focus' style.
const HERO_SHARE = 0.62
// The empty-rectangle search is O(n^4) in obstacle edges. Nobody pins this many
// boxes; above the cap we skip it and use the whole canvas.
const MAX_OBSTACLES = 20

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), hi)
}

function fracOverlap(a: FracGeom, b: FracGeom, eps = 1e-4): boolean {
  return (
    a.fx < b.fx + b.fw - eps
    && a.fx + a.fw > b.fx + eps
    && a.fy < b.fy + b.fh - eps
    && a.fy + a.fh > b.fy + eps
  )
}

/**
 * Reading order: band rows by `fy` (10% of the canvas, matching the reflow's
 * banding) so boxes on roughly the same row read left→right, then break ties by
 * `fx`. Hidden boxes sort last whatever their position.
 */
export function readingOrder<T extends LayoutBox>(boxes: T[]): T[] {
  const band = 0.1
  return [...boxes].sort((a, b) => {
    if (!!a.hidden !== !!b.hidden) return a.hidden ? 1 : -1
    const ra = Math.round(a.fy / band)
    const rb = Math.round(b.fy / band)
    return ra !== rb ? ra - rb : a.fx - b.fx
  })
}

/**
 * Largest empty axis-aligned rectangle of `frame` (default: the whole unzoomed
 * canvas) that misses every obstacle, in fractions. Candidate edges come from the
 * obstacles themselves plus the frame border — enough, because an optimal empty
 * rectangle can always be grown until each of its sides touches an obstacle edge
 * or the frame edge. With no obstacles (the common case) this is the frame.
 */
export function freeRegion(obstacles: FracGeom[], frame: Region = FULL_FRAME): Region {
  const full: Region = { ...frame }
  const x0 = frame.fx
  const x1 = frame.fx + frame.fw
  const y0 = frame.fy
  const y1 = frame.fy + frame.fh
  // An obstacle wholly outside the frame takes nothing from it.
  const blockers = obstacles.filter((o) =>
    o.fw > 1e-3 && o.fh > 1e-3 && fracOverlap(o, frame)
  )
  if (!blockers.length || blockers.length > MAX_OBSTACLES) return full

  const xs = new Set<number>([x0, x1])
  const ys = new Set<number>([y0, y1])
  for (const o of blockers) {
    xs.add(clamp(o.fx, x0, x1))
    xs.add(clamp(o.fx + o.fw, x0, x1))
    ys.add(clamp(o.fy, y0, y1))
    ys.add(clamp(o.fy + o.fh, y0, y1))
  }
  const X = [...xs].sort((a, b) => a - b)
  const Y = [...ys].sort((a, b) => a - b)

  let best: Region | null = null
  let bestArea = 0
  for (let i = 0; i < X.length - 1; i++) {
    for (let j = i + 1; j < X.length; j++) {
      const fw = X[j]! - X[i]!
      if (fw <= 0) continue
      for (let k = 0; k < Y.length - 1; k++) {
        for (let l = k + 1; l < Y.length; l++) {
          const fh = Y[l]! - Y[k]!
          // Prune before the (expensive) obstacle scan: only a bigger rect can win.
          if (fw * fh <= bestArea) continue
          const r: Region = { fx: X[i]!, fy: Y[k]!, fw, fh }
          if (blockers.some((o) => fracOverlap(r, o))) continue
          best = r
          bestArea = fw * fh
        }
      }
    }
  }
  return best ?? full
}

/**
 * Raise every entry below `min` up to it, paying for the increase out of the
 * entries that have room, so the sum stays exactly `total`. When even the minimum
 * doesn't fit, everything shares the space equally — a sliver each beats one box
 * eating the strip.
 */
function enforceMin(sizes: number[], min: number, total: number): number[] {
  const n = sizes.length
  if (!n) return sizes
  if (min * n >= total) return sizes.map(() => total / n)
  const out = [...sizes]
  // Each pass can push a donor below the minimum, so repeat until it settles.
  for (let pass = 0; pass < 6; pass++) {
    let need = 0
    for (let i = 0; i < n; i++) {
      if (out[i]! < min) {
        need += min - out[i]!
        out[i] = min
      }
    }
    if (need <= 1e-9) break
    let surplus = 0
    for (const v of out) surplus += Math.max(0, v - min)
    if (surplus <= 1e-9) break
    const k = Math.max(0, 1 - need / surplus)
    for (let i = 0; i < n; i++) if (out[i]! > min) out[i] = min + (out[i]! - min) * k
  }
  return out
}

/** One box reduced to what the arrangers need: its id and its shape. */
interface Cell {
  id: string
  aspect: number
}

/** A rectangle in region-local pixels (origin = the region's top-left corner). */
interface LocalRect {
  id: string
  x: number
  y: number
  w: number
  h: number
}

interface Row {
  cells: Cell[]
  aspects: number[]
}

/**
 * Split cells into `rowCount` rows in reading order, balancing each row's total
 * aspect around the average. Every row keeps at least one cell.
 */
function splitRows(cells: Cell[], aspects: number[], rowCount: number): Row[] {
  const n = cells.length
  const target = aspects.reduce((s, v) => s + v, 0) / rowCount
  const rows: Row[] = []
  let i = 0
  for (let r = 0; r < rowCount; r++) {
    const after = rowCount - r - 1 // rows still to come after this one
    const row: Row = { cells: [], aspects: [] }
    let sum = 0
    while (i < n) {
      // Leave at least one cell for each remaining row.
      if (row.cells.length && n - i <= after) break
      const a = aspects[i]!
      // Stop when overshooting the target would be worse than stopping short.
      if (row.cells.length && after > 0 && Math.abs(sum + a - target) > Math.abs(sum - target)) break
      row.cells.push(cells[i]!)
      row.aspects.push(a)
      sum += a
      i++
    }
    if (row.cells.length) rows.push(row)
  }
  // Rounding can leave a tail: it belongs to the last row.
  const last = rows[rows.length - 1]
  while (i < n && last) {
    last.cells.push(cells[i]!)
    last.aspects.push(aspects[i]!)
    i++
  }
  return rows
}

/**
 * Resolve rows into pixel rects: every row fills the full width (each cell taking
 * the share its aspect asks for), and the rows' natural heights — a row of total
 * aspect T is W/T tall when it fills the width — are scaled so together they fill
 * the full height. The last cell of a row and the last row absorb float drift so
 * the tiling is exact.
 */
function layoutRows(rows: Row[], w: number, h: number): LocalRect[] {
  const natural = rows.map((r) => w / r.aspects.reduce((s, v) => s + v, 0))
  const sum = natural.reduce((s, v) => s + v, 0)
  const scaled = sum > 0 ? natural.map((v) => (v * h) / sum) : natural.map(() => h / rows.length)
  const heights = enforceMin(scaled, MIN_PX.h, h)

  const out: LocalRect[] = []
  let y = 0
  rows.forEach((row, r) => {
    const lastRow = r === rows.length - 1
    const rowH = lastRow ? h - y : heights[r]!
    const total = row.aspects.reduce((s, v) => s + v, 0)
    const widths = enforceMin(row.aspects.map((a) => (a / total) * w), MIN_PX.w, w)
    let x = 0
    row.cells.forEach((c, i) => {
      const cw = i === row.cells.length - 1 ? w - x : widths[i]!
      out.push({ id: c.id, x, y, w: cw, h: rowH })
      x += cw
    })
    y += heights[r]!
  })
  return out
}

/**
 * The 'auto' style — justified rows. Row count comes from the geometry itself:
 * with total aspect S on a region of aspect A, R rows each want aspect A·R, so
 * S ≈ A·R² and R ≈ √(S/A). The same idea as a justified photo gallery, which is
 * what makes the result look composed rather than tiled.
 */
function justify(cells: Cell[], w: number, h: number): LocalRect[] {
  const n = cells.length
  if (!n || w <= 0 || h <= 0) return []
  const aspects = cells.map((c) => clamp(c.aspect, MIN_ASPECT, MAX_ASPECT))
  const total = aspects.reduce((s, v) => s + v, 0)
  const rowCount = clamp(Math.round(Math.sqrt(total / (w / h))) || 1, 1, n)
  return layoutRows(splitRows(cells, aspects, rowCount), w, h)
}

/** The 'grid' style — equal tiles, column count picked to keep cells near square. */
function gridLayout(cells: Cell[], w: number, h: number): LocalRect[] {
  const n = cells.length
  if (!n || w <= 0 || h <= 0) return []
  const maxCols = Math.max(1, Math.floor(w / MIN_PX.w))
  const wanted = Math.round(Math.sqrt((n * (w / h)) / GRID_TILE_ASPECT)) || 1
  const cols = clamp(wanted, 1, Math.min(n, maxCols))
  const rows = Math.ceil(n / cols)
  const rowH = h / rows
  const out: LocalRect[] = []
  for (let r = 0; r < rows; r++) {
    const start = r * cols
    const count = Math.min(cols, n - start)
    if (count <= 0) break
    // A short last row stretches to fill the width rather than leaving a hole.
    const cellW = w / count
    const y = r * rowH
    for (let i = 0; i < count; i++) {
      const x = i * cellW
      out.push({
        id: cells[start + i]!.id,
        x,
        y,
        w: i === count - 1 ? w - x : cellW,
        h: r === rows - 1 ? h - y : rowH
      })
    }
  }
  return out
}

/** The 'columns' / 'rows' styles — one strip each, sized by the boxes' own weights. */
function stripLayout(cells: Cell[], weights: number[], w: number, h: number, axis: 'x' | 'y'): LocalRect[] {
  const n = cells.length
  if (!n || w <= 0 || h <= 0) return []
  const span = axis === 'x' ? w : h
  const min = axis === 'x' ? MIN_PX.w : MIN_PX.h
  const total = weights.reduce((s, v) => s + v, 0)
  const raw = total > 0 ? weights.map((v) => (v / total) * span) : weights.map(() => span / n)
  const sizes = enforceMin(raw, min, span)
  const out: LocalRect[] = []
  let p = 0
  cells.forEach((c, i) => {
    const size = i === n - 1 ? span - p : sizes[i]!
    out.push(axis === 'x' ? { id: c.id, x: p, y: 0, w: size, h } : { id: c.id, x: 0, y: p, w, h: size })
    p += size
  })
  return out
}

/**
 * The 'focus' style — the box that already carries the most canvas becomes a hero
 * along the region's long axis, and the rest are justified into the strip beside
 * (or under) it.
 */
function focusLayout(cells: Cell[], areas: number[], w: number, h: number): LocalRect[] {
  const n = cells.length
  if (n <= 1 || w <= 0 || h <= 0) return justify(cells, w, h)
  let hero = 0
  for (let i = 1; i < n; i++) if (areas[i]! > areas[hero]!) hero = i
  const rest = cells.filter((_, i) => i !== hero)

  const landscape = w >= h
  const span = landscape ? w : h
  const min = landscape ? MIN_PX.w : MIN_PX.h
  // The hero can never eat the whole region: the rest always keeps room.
  const heroSpan = clamp(span * HERO_SHARE, Math.min(min, span / 2), Math.max(span - min, span / 2))
  const restSpan = span - heroSpan

  const out: LocalRect[] = []
  if (landscape) {
    out.push({ id: cells[hero]!.id, x: 0, y: 0, w: heroSpan, h })
    for (const r of justify(rest, restSpan, h)) out.push({ ...r, x: r.x + heroSpan })
  } else {
    out.push({ id: cells[hero]!.id, x: 0, y: 0, w, h: heroSpan })
    for (const r of justify(rest, w, restSpan)) out.push({ ...r, y: r.y + heroSpan })
  }
  return out
}

/**
 * Project region-local pixels back to canvas fractions and merge the seams: a box
 * that isn't on the region's leading edge grows backwards by the border-merge
 * pixel so its border lands ON its neighbour's — the same single-seam look the
 * drag magnet produces. Boxes on a region edge that is itself the canvas edge
 * stay put, so the arrangement never leaves the canvas.
 */
function toFractions(rects: LocalRect[], region: Region, b: Bounds): PlacedBox[] {
  const mx = BORDER_MERGE_PX / b.w
  const my = BORDER_MERGE_PX / b.h
  const pinnedLeft = region.fx <= 1e-6
  const pinnedTop = region.fy <= 1e-6
  return rects.map((r) => {
    const leadX = r.x <= 0.5 && pinnedLeft
    const leadY = r.y <= 0.5 && pinnedTop
    const fx = region.fx + r.x / b.w
    const fy = region.fy + r.y / b.h
    const fw = r.w / b.w
    const fh = r.h / b.h
    return {
      id: r.id,
      fx: leadX ? fx : fx - mx,
      fy: leadY ? fy : fy - my,
      fw: leadX ? fw : fw + mx,
      fh: leadY ? fh : fh + my
    }
  })
}

/**
 * Arrange every unlocked canvas-level box into a full-bleed layout and return its
 * new canvas fractions. Locked boxes are absent from the result (they don't move)
 * and reserve their space. Returns [] when there is nothing to move.
 *
 * `frame` is the canvas to fill, in fractions — the unzoomed viewport by default,
 * `zoomFrame(zoom)` for a screen drawn at another canvas zoom. `b` stays the
 * unzoomed viewport in pixels: it is what fractions are relative to.
 */
export function autoLayout(
  boxes: LayoutBox[],
  b: Bounds,
  style: LayoutStyle = 'auto',
  frame: Region = FULL_FRAME
): PlacedBox[] {
  if (!boxes.length || b.w <= 0 || b.h <= 0 || frame.fw <= 0 || frame.fh <= 0) return []
  const movable = boxes.filter((x) => !x.locked)
  if (!movable.length) return []

  const region = freeRegion(boxes.filter((x) => x.locked), frame)
  const rw = region.fw * b.w
  const rh = region.fh * b.h
  if (rw <= 0 || rh <= 0) return []

  const ordered = readingOrder(movable)
  const cells: Cell[] = ordered.map((x) => ({
    id: x.id,
    aspect: (x.fw * b.w) / Math.max(1, x.fh * b.h)
  }))

  let local: LocalRect[]
  switch (style) {
    case 'grid':
      local = gridLayout(cells, rw, rh)
      break
    case 'columns':
      local = stripLayout(cells, ordered.map((x) => x.fw), rw, rh, 'x')
      break
    case 'rows':
      local = stripLayout(cells, ordered.map((x) => x.fh), rw, rh, 'y')
      break
    case 'focus':
      local = focusLayout(cells, ordered.map((x) => x.fw * x.fh), rw, rh)
      break
    default:
      local = justify(cells, rw, rh)
  }
  return toFractions(local, region, b)
}

/** Space between two docked tiles, and between the dock and the widgets under it, px.
 *  Tiles read as a row of app icons, so unlike widgets they don't meet edge to edge. */
export const TILE_GAP_PX = 12

/**
 * Line collapsed tiles up as a dock along the top of `frame`, in reading order,
 * wrapping onto a new row when the frame is full — the "home screen" half of the
 * Arrange tool. Every tile keeps its {@link TILE_PX} square. Returns where each
 * tile goes and the part of the frame left for the widgets, below the dock.
 *
 * When the dock would eat the frame's whole height (a tiny canvas, dozens of
 * tiles), the widgets get the full frame back and the tiles overlap them rather
 * than squeezing the widgets to nothing.
 */
export function dockTiles(
  tiles: LayoutBox[],
  b: Bounds,
  frame: Region = FULL_FRAME
): { placed: PlacedBox[]; rest: Region } {
  if (!tiles.length || b.w <= 0 || b.h <= 0) return { placed: [], rest: frame }
  const tw = TILE_PX / b.w
  const th = TILE_PX / b.h
  const gx = TILE_GAP_PX / b.w
  const gy = TILE_GAP_PX / b.h
  const perRow = Math.max(1, Math.floor((frame.fw + gx) / (tw + gx)))
  const placed = readingOrder(tiles).map((t, i) => ({
    id: t.id,
    fx: frame.fx + (i % perRow) * (tw + gx),
    fy: frame.fy + Math.floor(i / perRow) * (th + gy),
    fw: tw,
    fh: th
  }))
  const rows = Math.ceil(tiles.length / perRow)
  const used = rows * th + rows * gy
  const restH = frame.fh - used
  if (restH < MIN_PX.h / b.h) return { placed, rest: frame }
  return { placed, rest: { fx: frame.fx, fy: frame.fy + used, fw: frame.fw, fh: restH } }
}
