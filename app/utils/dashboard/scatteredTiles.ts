// When to suggest "Arrange": collapsed tiles left scattered over a screen.
//
// Tiles are app icons; a few of them strewn across the canvas is the mess the
// Arrange tool now tidies into a dock (see dockTiles). The suggestion only makes
// sense when there are enough of them to be a mess and they are NOT already lined
// up: all on one row, or packed in the dock's rows at the top-left.

export interface TileBox { fx: number; fy: number; fw: number; fh: number }

/** Fewer tiles than this never reads as a mess. */
export const SCATTER_MIN_TILES = 3

export function tilesLookScattered(tiles: readonly TileBox[]): boolean {
  if (tiles.length < SCATTER_MIN_TILES) return false
  const tileH = Math.max(...tiles.map((t) => t.fh))
  // Rows: tiles whose tops sit within half a tile of each other.
  const tops = [...tiles.map((t) => t.fy)].sort((a, b) => a - b)
  let rows = 1
  for (let i = 1; i < tops.length; i++) if (tops[i]! - tops[i - 1]! > tileH / 2) rows++
  // A dock: every row starts at the frame's left and the rows are stacked tight.
  const minX = Math.min(...tiles.map((t) => t.fx))
  const minY = Math.min(...tiles.map((t) => t.fy))
  const maxY = Math.max(...tiles.map((t) => t.fy + t.fh))
  const tight = maxY - minY <= rows * tileH * 1.6
  if (rows === 1) return false
  return !(tight && minX < 0.02)
}
