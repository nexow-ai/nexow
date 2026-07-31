// Shared state for the arrange gesture's SWAP outcome, on both canvas layouts:
// dragging a box by its header and dropping it onto another box trades their
// spots. On the free canvas that trades their stored rects (position + size); in
// the small-screen reflow it trades their slots in the phone stack. The dragging
// box's useWidgetDrag writes here; every box reads it to render the "drop here"
// highlight on the current target.
export function useBoxSwap() {
  // Box id being dragged, or null when no arrange drag is in progress.
  const sourceId = useState<string | null>('nexow-box-swap-source', () => null)
  // Box id currently under the pointer (never the source itself).
  const targetId = useState<string | null>('nexow-box-swap-target', () => null)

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
