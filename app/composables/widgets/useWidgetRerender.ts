// Per-widget "rerender" counter — the one thing a running widget could not do
// from the outside.
//
// A generated widget is a module booted once inside its sandboxed iframe: if its
// render() throws on a bad payload, a stream drops, or it simply drifted after
// hours of live data, nothing short of editing the code (which rebuilds the frame
// via its content hash) restarted it. Bumping this rev is folded into the iframe's
// structural key (WidgetsRuntime.frameKey), so a bump tears the document down and
// boots the SAME code again from scratch — a hard refresh scoped to one box.
//
// Ephemeral by design: it is a manual "try that again", not widget state, so it
// never persists and never syncs.
export function useWidgetRerender() {
  const revs = useState<Record<string, number>>('nexow-widget-rerender', () => ({}))

  /** This widget's rebuild counter (0 until it has ever been rerendered). */
  function rev(id: string): number {
    return revs.value[id] ?? 0
  }

  /** Tear down and re-boot the widget's iframe with its current code. */
  function rerender(id: string): void {
    revs.value = { ...revs.value, [id]: (revs.value[id] ?? 0) + 1 }
  }

  /** One write that bumps every given widget — used by the toolbar's refresh-all. */
  function rerenderAll(ids: readonly string[]): void {
    if (!ids.length) return
    const next = { ...revs.value }
    for (const id of ids) next[id] = (next[id] ?? 0) + 1
    revs.value = next
  }

  return { revs, rev, rerender, rerenderAll }
}
