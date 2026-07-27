// Pure helpers for span-grid tiles (the Explore mosaic and moodboards): tiles
// live on a 3-column dense CSS grid and can span 1 or 2 tracks per axis.

export interface TileSpan {
  x: 1 | 2
  y: 1 | 2
}

/** Per-axis unit size of a 1×1 tile, in px. */
export interface TileUnit {
  w: number
  h: number
}

function snapAxis(px: number, unitPx: number, gapPx: number): 1 | 2 {
  if (unitPx <= 0) return 1
  // A dimension snaps to 2 once the dragged size crosses 1.5 tiles.
  return px > unitPx * 1.5 + gapPx / 2 ? 2 : 1
}

/** Snap a dragged tile size to the nearest span (1×1 / 2×1 / 1×2 / 2×2). */
export function snapSpan(widthPx: number, heightPx: number, unit: TileUnit, gapPx = 0): TileSpan {
  return {
    x: snapAxis(widthPx, unit.w, gapPx),
    y: snapAxis(heightPx, unit.h, gapPx)
  }
}

export function sameSpan(a: TileSpan, b: TileSpan): boolean {
  return a.x === b.x && a.y === b.y
}

export function isTileSpan(value: unknown): value is TileSpan {
  if (typeof value !== 'object' || value === null) return false
  const span = value as Record<string, unknown>
  return (span.x === 1 || span.x === 2) && (span.y === 1 || span.y === 2)
}

/** Validates a persisted { postId → span } map (corrupted storage falls back). */
export function isValidSpanMap(value: unknown): value is Record<string, TileSpan> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  return Object.values(value).every(isTileSpan)
}
