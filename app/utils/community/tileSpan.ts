// Pure helpers for span-grid tiles (the Explore mosaic and moodboards): tiles
// live on a 3-column dense CSS grid and can span 1, 2 or 3 tracks per axis —
// 3×3 is the full width of the grid, so "as big as it goes" is reachable.

/** Columns in the span grid; also the largest span an axis can take. */
export const TILE_COLUMNS = 3
export const MAX_TILE_SPAN = TILE_COLUMNS

export type TileAxis = 1 | 2 | 3

export interface TileSpan {
  x: TileAxis
  y: TileAxis
}

/** Per-axis unit size of a 1×1 tile, in px. */
export interface TileUnit {
  w: number
  h: number
}

/** Round to a whole track count inside 1..max (NaN/negative degrade to 1). */
export function clampAxis(value: number, max: number = MAX_TILE_SPAN): TileAxis {
  if (!Number.isFinite(value)) return 1
  const rounded = Math.round(value)
  if (rounded < 1) return 1
  return Math.min(rounded, Math.max(1, Math.round(max))) as TileAxis
}

function snapAxis(px: number, unitPx: number, gapPx: number, max: number): TileAxis {
  if (unitPx <= 0) return 1
  // n tracks measure n * unit + (n - 1) * gap, so adding one gap to the dragged
  // size makes the track count a plain division. Rounding puts the switch
  // halfway between neighbouring sizes (1×1 grows at 1.5 tiles, and so on).
  return clampAxis((px + gapPx) / (unitPx + gapPx), max)
}

/**
 * Snap a dragged tile size to the nearest span, capped at `max` tracks/axis.
 *
 * `maxY` exists because a grid can be narrower than it is tall: the marketplace
 * shelf drops to one or two columns in a narrow panel, where a card must still be
 * allowed to grow DOWNWARDS. Omit it and both axes share `max`, which is what the
 * square Explore mosaic wants.
 */
export function snapSpan(
  widthPx: number,
  heightPx: number,
  unit: TileUnit,
  gapPx = 0,
  max: number = MAX_TILE_SPAN,
  maxY: number = max
): TileSpan {
  return {
    x: snapAxis(widthPx, unit.w, gapPx, max),
    y: snapAxis(heightPx, unit.h, gapPx, maxY)
  }
}

/** Tap-cycle ladder for the Explore mosaic — mixes squares and rectangles so
 *  every allowed span (1×1 … 3×3, minus 3×1) is a tap away without dragging. */
const SIZE_LADDER: readonly TileSpan[] = [
  { x: 1, y: 1 },
  { x: 1, y: 2 },
  { x: 2, y: 1 },
  { x: 2, y: 2 },
  { x: 1, y: 3 },
  { x: 2, y: 3 },
  { x: 3, y: 2 },
  { x: 3, y: 3 }
]

/**
 * The next size when the grip is TAPPED rather than dragged.
 *
 * Dragging alone can't reach every size: the grip of a tile in the last column
 * (or the last visible row) sits against the window edge, and growing needs
 * half a track of pointer travel that simply isn't there. Tapping cycles
 * regardless of where the tile sits.
 *
 * When both axes share a 3-track cap, the cycle walks the mixed SIZE_LADDER.
 * In a one-column grid (maxX=1) it becomes a HEIGHT cycle (1×1 → 1×2 → 1×3).
 */
export function nextTileSize(
  span: TileSpan,
  max: number = MAX_TILE_SPAN,
  maxY: number = max
): TileSpan {
  const maxX = Math.max(1, Math.round(max))
  const maxHeight = Math.max(1, Math.round(maxY))

  // Narrow shelf: only height can grow — keep the old height-only ladder.
  if (maxX === 1 && maxHeight > 1) {
    const next = span.y >= maxHeight ? 1 : span.y + 1
    return { x: 1, y: clampAxis(next, maxHeight) }
  }

  const ladder = SIZE_LADDER.filter((s) => s.x <= maxX && s.y <= maxHeight)
  if (!ladder.length) return { x: 1, y: 1 }

  const idx = ladder.findIndex((s) => s.x === span.x && s.y === span.y)
  if (idx < 0) return ladder[0]!
  return ladder[(idx + 1) % ladder.length]!
}

/** Nudge one axis a track at a time — keyboard resizing on the focused grip. */
export function stepSpan(
  span: TileSpan,
  dx: number,
  dy: number,
  max: number = MAX_TILE_SPAN,
  maxY: number = max
): TileSpan {
  return {
    x: clampAxis(span.x + dx, max),
    y: clampAxis(span.y + dy, maxY)
  }
}

export function sameSpan(a: TileSpan, b: TileSpan): boolean {
  return a.x === b.x && a.y === b.y
}

export function isTileSpan(value: unknown): value is TileSpan {
  if (typeof value !== 'object' || value === null) return false
  const span = value as Record<string, unknown>
  return isAxis(span.x) && isAxis(span.y)
}

function isAxis(value: unknown): value is TileAxis {
  return value === 1 || value === 2 || value === 3
}

/** Validates a persisted { postId → span } map (corrupted storage falls back). */
export function isValidSpanMap(value: unknown): value is Record<string, TileSpan> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  return Object.values(value).every(isTileSpan)
}
