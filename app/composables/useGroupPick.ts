// Shared state for the "Join with…" gesture — the single-target analogue of
// useLinkPick (the multi-select "Group" gesture uses useWidgetSelection instead).
// A widget's context menu calls start(widgetId), arming a pending SOURCE; the
// canvas shows a pointer-capturing shield and resolves the TARGET (another widget
// → new tabs Join of the two; an existing group → add the source to it) by
// geometry. Kept tiny + global via useState.

export function useGroupPick() {
  const sourceId = useState<string | null>('nexow-group-pick-source', () => null)

  /** Begin picking a target to join `id` with. */
  function start(id: string) {
    sourceId.value = id
  }

  /** Abort / clear the pending pick. */
  function reset() {
    sourceId.value = null
  }

  return { sourceId, start, reset }
}
