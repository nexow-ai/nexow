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

/** Snap a dragged tile size to the nearest span, capped at `max` tracks/axis. */
export function snapSpan(
  widthPx: number,
  heightPx: number,
  unit: TileUnit,
  gapPx = 0,
  max: number = MAX_TILE_SPAN
): TileSpan {
  return {
    x: snapAxis(widthPx, unit.w, gapPx, max),
    y: snapAxis(heightPx, unit.h, gapPx, max)
  }
}

/**
 * The next size when the grip is TAPPED rather than dragged: small → medium →
 * large → small, square at every stop.
 *
 * Dragging alone can't reach every size: the grip of a tile in the last column
 * (or the last visible row) sits against the window edge, and growing needs
 * half a track of pointer travel that simply isn't there. Tapping cycles
 * regardless of where the tile sits, so minimum and maximum are always at most
 * two taps away.
 */
export function nextTileSize(span: TileSpan, max: number = MAX_TILE_SPAN): TileSpan {
  const cap = Math.max(1, Math.round(max))
  const current = Math.max(span.x, span.y)
  const next = current >= cap ? 1 : current + 1
  return { x: clampAxis(next, cap), y: clampAxis(next, cap) }
}

/** Nudge one axis a track at a time — keyboard resizing on the focused grip. */
export function stepSpan(
  span: TileSpan,
  dx: number,
  dy: number,
  max: number = MAX_TILE_SPAN
): TileSpan {
  return {
    x: clampAxis(span.x + dx, max),
    y: clampAxis(span.y + dy, max)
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
