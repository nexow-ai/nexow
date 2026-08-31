// Which version of a widget the EDITOR is looking at — shared across the whole
// builder panel, so the Chat rail, the Wires tab and the Code tab can never
// disagree about it.
//
// It is deliberately NOT the same thing as `WidgetRecord.activeVersionId`:
//
//   · ACTIVE is what RUNS. It lives in the widget record, rides cloud sync, and
//     changing it swaps the code under a widget that may be on screen in front of
//     someone.
//   · PICKED is what you are READING. Clicking a node on the version rail is an act
//     of inspection — "show me v4" — and used to restore it, which silently
//     rebuilt the running widget as a side effect of looking at its history.
//
// Splitting them is what lets the Code tab show v4's source and the Wires tab show
// v4's data sources while the canvas keeps running the version it was running, and
// what gives the run prompt (WidgetsVersionRunPrompt) something to ask about when
// you return to the Widget tab: run the latest, or run the one you were reading.
//
// Ephemeral, like useWidgetView: a reload lands you back on what the widget runs.

export interface WidgetVersionPick {
  /** The version being inspected. Always a LOCAL version id — an inherited commit
   *  has no code on this device and cannot be picked. */
  versionId: string
  /**
   * The "you aren't on the latest version" prompt has been answered for this pick.
   *
   * Without it the prompt fires on every single return to the Widget tab for as long
   * as the pick stands — including immediately after the user chose "Run v4", which
   * would be the app arguing with a decision it just took.
   */
  answered?: boolean
}

export function useWidgetVersionPick() {
  // Keyed by widget id; absent = "following the active version". A plain reactive
  // object (not a Map) so useState's deep reactivity tracks per-id reads/writes.
  const picks = useState<Record<string, WidgetVersionPick>>('nexow-widget-version-pick', () => ({}))

  function get(widgetId: string): WidgetVersionPick | null {
    return picks.value[widgetId] ?? null
  }

  /** The picked version id, or null when the editor is following the active one. */
  function pickedId(widgetId: string): string | null {
    return picks.value[widgetId]?.versionId ?? null
  }

  /** Inspect a version. Passing null (or the widget's own active version, from the
   *  caller's side) goes back to following whatever is running. */
  function pick(widgetId: string, versionId: string | null): void {
    if (!versionId) return clear(widgetId)
    const current = picks.value[widgetId]
    // Re-picking the SAME version keeps its answered flag: the user already told us
    // what to run, and re-reading it is not a new question.
    if (current?.versionId === versionId) return
    picks.value = { ...picks.value, [widgetId]: { versionId } }
  }

  /** The run prompt has been answered for the current pick — don't ask again. */
  function markAnswered(widgetId: string): void {
    const current = picks.value[widgetId]
    if (!current || current.answered) return
    picks.value = { ...picks.value, [widgetId]: { ...current, answered: true } }
  }

  /** Follow the active version again (a new build landed, or the user ran latest). */
  function clear(widgetId: string): void {
    if (!(widgetId in picks.value)) return
    const next = { ...picks.value }
    delete next[widgetId]
    picks.value = next
  }

  return { picks, get, pickedId, pick, markAnswered, clear }
}
