// Shared state for the two canvas "create a link" gestures: the context-menu
// "Link to…" action and dragging from a widget's bottom rhombus port. Both set a
// pending SOURCE widget; choosing a TARGET sets targetId. The source WidgetBox
// watches for (sourceId === me && targetId) to open its Links tab prefilled with
// the target, then reset(). While a rhombus drag is in progress, `dragging` is
// true and `pointer` tracks the cursor (viewport coords) so the canvas can draw a
// live connecting line. Kept tiny and global via useState so any widget can join.

export function useLinkPick() {
  const sourceId = useState<string | null>('nexow-link-pick-source', () => null)
  const targetId = useState<string | null>('nexow-link-pick-target', () => null)
  const dragging = useState<boolean>('nexow-link-pick-dragging', () => false)
  const pointer = useState<{ x: number; y: number }>('nexow-link-pick-pointer', () => ({ x: 0, y: 0 }))

  /** Begin picking a target for `id` (context-menu flow, no live line). */
  function start(id: string) {
    targetId.value = null
    sourceId.value = id
  }

  /** Begin a rhombus drag from `id`, seeding the live line at (x, y). */
  function startDrag(id: string, x: number, y: number) {
    targetId.value = null
    sourceId.value = id
    pointer.value = { x, y }
    dragging.value = true
  }

  /** Update the live line's free end (viewport coords). */
  function movePointer(x: number, y: number) {
    pointer.value = { x, y }
  }

  /** Choose a target (ignored if it's the source or no pick is active). */
  function choose(id: string) {
    if (sourceId.value && sourceId.value !== id) targetId.value = id
  }

  /** End the drag but keep any pending pick (the source consumes targetId). */
  function endDrag() {
    dragging.value = false
  }

  /** Abort / clear the pending pick. */
  function reset() {
    sourceId.value = null
    targetId.value = null
    dragging.value = false
  }

  return { sourceId, targetId, dragging, pointer, start, startDrag, movePointer, choose, endDrag, reset }
}
