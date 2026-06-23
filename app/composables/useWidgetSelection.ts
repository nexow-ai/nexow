// Multi-select state for the "Group" gesture. Two entry points build the same
// selection: shift-clicking widget headers, or the context-menu "Group with…"
// which turns on `selecting` (a canvas-wide click-to-pick mode). When either is
// active a bottom-right toast confirms (Create Group) or cancels. Global
// (useState) so the canvas, the toast, and every WidgetBox share it. Stored as
// an array (serialisable) rather than a Set.

export function useWidgetSelection() {
  const selectedIds = useState<string[]>('nexow-widget-selection', () => [])
  // True while the "Group with…" click-to-pick mode is active (canvas shows a
  // shield + the confirm toast even before a second widget is picked).
  const selecting = useState<boolean>('nexow-widget-selecting', () => false)

  function has(id: string): boolean {
    return selectedIds.value.includes(id)
  }

  function toggle(id: string) {
    selectedIds.value = has(id) ? selectedIds.value.filter((x) => x !== id) : [...selectedIds.value, id]
  }

  function add(id: string) {
    if (!has(id)) selectedIds.value = [...selectedIds.value, id]
  }

  /** Enter click-to-pick mode, seeded with the widget the menu was opened on. */
  function start(id: string) {
    selecting.value = true
    add(id)
  }

  function clear() {
    selecting.value = false
    if (selectedIds.value.length) selectedIds.value = []
  }

  // Enough to actually form a group (≥2).
  const isMulti = computed(() => selectedIds.value.length > 1)
  // Whether the confirm toast should be shown.
  const active = computed(() => selecting.value || isMulti.value)

  return { selectedIds, selecting, has, toggle, add, start, clear, isMulti, active }
}
