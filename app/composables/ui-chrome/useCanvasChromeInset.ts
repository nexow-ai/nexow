// How much of the canvas the floating bottom chrome occupies — the dock pill
// and, when it is docked to the window floor, the toolbar tray. Fullscreen /
// maximize overlays fill the canvas, so without this inset they paint over
// that chrome (the dock sits ON the canvas, not beside it).
//
// Dock.vue is the only writer: it measures the pill and publishes the reserved
// band. Boxes read it. Auto-hide folding is ignored on purpose — a fullscreen
// widget should not grow and shrink as the puck tucks away.

const BOTTOM_KEY = 'nexow-canvas-chrome-bottom'

export function useCanvasChromeInset() {
  const bottom = useState<number>(BOTTOM_KEY, () => 0)
  return { bottom }
}

/** Publish the reserved bottom band, in canvas (layout) pixels. */
export function reportCanvasChromeBottom(px: number): void {
  useState<number>(BOTTOM_KEY, () => 0).value = Math.max(0, Math.round(px))
}
