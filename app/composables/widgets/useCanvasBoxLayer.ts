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

  /** Which overlay each box is in. `raisedIds` can't say — it stays set through the
   *  restore animation and covers both overlays — and the Copilot's "maximize" /
   *  "restore" must know whether a box is maximized or in its own fullscreen. */
  const modes = useState<Record<string, 'maximized' | 'fullscreen'>>('nexow-canvas-box-modes', () => ({}))

  function markMode(id: string, mode: 'maximized' | 'fullscreen' | null) {
    const cur = modes.value
    if ((cur[id] ?? null) === mode) return
    const next = { ...cur }
    if (mode) next[id] = mode
    else delete next[id]
    modes.value = next
  }

  return { raisedIds, markRaised, othersRaised, modes, markMode }
}

/** Test-only: drop the roster so a leftover raise cannot leak between cases. */
export function resetCanvasBoxLayer(): void {
  useState<string[]>('nexow-canvas-raised-ids', () => []).value = []
  useState<Record<string, 'maximized' | 'fullscreen'>>('nexow-canvas-box-modes', () => ({})).value = {}
}
