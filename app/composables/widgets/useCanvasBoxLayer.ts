// Shared "which canvas boxes are raised" roster. WidgetBox and GroupBox both
// read it so a fullscreen widget buries every group/join (and the reverse),
// instead of each box guessing from its own local `raised` flag.
//
// useState (Nuxt app singleton) rather than a module-level ref: tests mount
// more than one box, and Vite can give each mount its own module copy.
export function useCanvasBoxLayer() {
  const raisedIds = useState<string[]>('nexow-canvas-raised-ids', () => [])

  function markRaised(id: string, on: boolean) {
    const cur = raisedIds.value
    const has = cur.includes(id)
    if (on === has) return
    raisedIds.value = on ? [...cur, id] : cur.filter((x) => x !== id)
  }

  function othersRaised(id: string) {
    return raisedIds.value.some((other) => other !== id)
  }

  return { raisedIds, markRaised, othersRaised }
}

/** Test-only: drop the roster so a leftover raise cannot leak between cases. */
export function resetCanvasBoxLayer(): void {
  useState<string[]>('nexow-canvas-raised-ids', () => []).value = []
}
