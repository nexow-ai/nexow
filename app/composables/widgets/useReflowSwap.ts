// Shared state for the reflow (small-screen) arrange gesture: while the canvas
// is in flex-wrap reflow, dragging a box by its header floats it over the stack
// and dropping it on another box swaps their stored canvas rects. The dragging
// box's useWidgetDrag writes here; every box reads it to render the "drop here"
// highlight on the current target.
export function useReflowSwap() {
  // Box id being dragged, or null when no swap drag is in progress.
  const sourceId = useState<string | null>('nexow-reflow-swap-source', () => null)
  // Box id currently under the pointer (never the source itself).
  const targetId = useState<string | null>('nexow-reflow-swap-target', () => null)

  function setSwap(source: string | null, target: string | null) {
    sourceId.value = source
    targetId.value = source ? target : null
  }

  function clearSwap() {
    sourceId.value = null
    targetId.value = null
  }

  return { sourceId, targetId, setSwap, clearSwap }
}
