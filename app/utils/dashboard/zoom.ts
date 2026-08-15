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
export const CANVAS_ZOOM_STEP = 0.1
export const CANVAS_ZOOM_MIN = 0.3
export const CANVAS_ZOOM_MAX = 2

/** Snap to the 10% grid and clamp to [30%, 200%]. Anything unusable — a missing
 *  value, a NaN out of a corrupted doc, a negative — reads as 100%. */
export function clampCanvasZoom(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return CANVAS_ZOOM_DEFAULT
  const stepped = Math.round(value / CANVAS_ZOOM_STEP) * CANVAS_ZOOM_STEP
  return Math.min(CANVAS_ZOOM_MAX, Math.max(CANVAS_ZOOM_MIN, Number(stepped.toFixed(2))))
}

/** The zoom one step in `direction` from `value`, clamped to the range. */
export function steppedCanvasZoom(value: unknown, direction: 1 | -1): number {
  return clampCanvasZoom(clampCanvasZoom(value) + direction * CANVAS_ZOOM_STEP)
}
