// Multi-select state shared by BOTH the "Group with…" and "Join with…" gestures
// (they differ only in the container they build, tracked by `mode`). Two entry
// points fill the same selection: shift-clicking widget headers, or a context-
// menu pick that turns on `selecting` (a canvas-wide click-to-pick mode). While
// active, a bottom-right toast confirms (Create Group / Create Join) or cancels.
// Global (useState) so the canvas, the toast, and every WidgetBox share it.
// Stored as an array (serialisable) rather than a Set.

export function useWidgetSelection() {
  const selectedIds = useState<string[]>('nexow-widget-selection', () => [])
  // True while the click-to-pick mode is active (canvas shows a shield + the
  // confirm toast even before a second widget is picked).
  const selecting = useState<boolean>('nexow-widget-selecting', () => false)
  // Which container the confirm toast will build: a frozen 'group' (preserves
  // the layout) or a 'join' (tabs). Drives the toast's label + the layout passed
  // to createGroup. Shift-click (no menu) defaults to 'group'.
  const mode = useState<'group' | 'join'>('nexow-widget-selection-mode', () => 'group')

  function has(id: string): boolean {
    return selectedIds.value.includes(id)
  }

  function toggle(id: string) {
    selectedIds.value = has(id) ? selectedIds.value.filter((x) => x !== id) : [...selectedIds.value, id]
  }

  function add(id: string) {
    if (!has(id)) selectedIds.value = [...selectedIds.value, id]
  }

  /** Enter click-to-pick mode for the given gesture, seeded with the widget the
   *  menu was opened on. Replaces any prior selection so a fresh "Group with…" /
   *  "Join with…" doesn't keep leftover shift-click members. */
  function start(id: string, kind: 'group' | 'join' = 'group') {
    mode.value = kind
    selecting.value = true
    selectedIds.value = [id]
  }

  function clear() {
    selecting.value = false
    mode.value = 'group'
    if (selectedIds.value.length) selectedIds.value = []
  }

  // Enough to actually form a group (≥2).
  const isMulti = computed(() => selectedIds.value.length > 1)
  // Whether the confirm toast should be shown.
  const active = computed(() => selecting.value || isMulti.value)

  return { selectedIds, selecting, mode, has, toggle, add, start, clear, isMulti, active }
}
