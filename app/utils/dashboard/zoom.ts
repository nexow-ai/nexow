// Canvas zoom: how big the canvas is drawn, per screen.
//
// Distinct from useUiZoom (Settings → General), which scales the WHOLE app —
// header, rail, panels and all — as a stand-in for browser page zoom. This one
// scales the canvas alone, so the chrome stays at its normal size while a screen
// several viewports wide can be pulled back far enough to see.
//
// It is deliberately a pure VIEW transform: widget geometry stays in the same
// 0..1 fractions of the unzoomed viewport, so nothing about a layout changes
// when it is zoomed, and a screen looks identical on a device that has never
// touched the control.

export const CANVAS_ZOOM_DEFAULT = 1
/** One menu / shortcut press. */
export const CANVAS_ZOOM_STEP = 0.1
/** The grid every stored zoom snaps to. Finer than a press so a wheel or pinch,
 *  which zooms in small multiplicative nudges, still moves at 10–20%. */
export const CANVAS_ZOOM_GRID = 0.05
export const CANVAS_ZOOM_MIN = 0.1
export const CANVAS_ZOOM_MAX = 4

/** Snap to the 5% grid and clamp to [10%, 400%]. Anything unusable — a missing
 *  value, a NaN out of a corrupted doc, a negative — reads as 100%. */
export function clampCanvasZoom(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return CANVAS_ZOOM_DEFAULT
  const stepped = Math.round(value / CANVAS_ZOOM_GRID) * CANVAS_ZOOM_GRID
  return Math.min(CANVAS_ZOOM_MAX, Math.max(CANVAS_ZOOM_MIN, Number(stepped.toFixed(2))))
}

/** The zoom one step in `direction` from `value`, clamped to the range. */
export function steppedCanvasZoom(value: unknown, direction: 1 | -1): number {
  // Floored at the minimum BEFORE clamping: 10% − 10% is 0, which clampCanvasZoom
  // reads as "unusable" and answers with 100%.
  return clampCanvasZoom(Math.max(CANVAS_ZOOM_MIN, clampCanvasZoom(value) + direction * CANVAS_ZOOM_STEP))
}

interface FracBox { fx: number; fy: number; fw: number; fh: number }

/**
 * The zoom and scroll offset (screen px) that frame `boxes` in a `viewport` with a
 * `pad` margin each side — "zoom to fit" and the agent's `focus`. Boxes are canvas
 * fractions, like everywhere else; null when there is nothing to frame.
 */
export function fitView(
  boxes: FracBox[],
  viewport: { w: number; h: number },
  pad = 0.06,
  /** Never closer than this (framing one small box shouldn't fill the screen with it). */
  maxZoom = CANVAS_ZOOM_MAX
): { zoom: number; left: number; top: number } | null {
  if (!boxes.length || !viewport.w || !viewport.h) return null
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const b of boxes) {
    x0 = Math.min(x0, b.fx * viewport.w)
    y0 = Math.min(y0, b.fy * viewport.h)
    x1 = Math.max(x1, (b.fx + b.fw) * viewport.w)
    y1 = Math.max(y1, (b.fy + b.fh) * viewport.h)
  }
  const bw = Math.max(1, x1 - x0)
  const bh = Math.max(1, y1 - y0)
  const room = 1 - 2 * pad
  // Floor to the grid rather than round, so the framed boxes never spill past the edge.
  const raw = Math.min((viewport.w * room) / bw, (viewport.h * room) / bh)
  const zoom = clampCanvasZoom(Math.min(maxZoom, Math.max(CANVAS_ZOOM_MIN, Math.floor(raw / CANVAS_ZOOM_GRID + 1e-9) * CANVAS_ZOOM_GRID)))
  return {
    zoom,
    left: Math.max(0, x0 * zoom - (viewport.w - bw * zoom) / 2),
    top: Math.max(0, y0 * zoom - (viewport.h - bh * zoom) / 2)
  }
}
