// useInlineRename — the shared state machine behind the "double-click a label to
// rename it" interaction. It replaces the hand-rolled editing/draft/inputRef +
// focus-and-select + commit-on-enter/blur, cancel-on-esc logic that was copied
// into WidgetBox.vue (widget title), AppHeader.vue (screen tab rename) and
// WidgetLibraryPanel.vue (row rename).
//
// `onCommit` receives the trimmed, non-empty value when the user confirms a
// rename. Empty/whitespace-only drafts are dropped (no commit), matching the
// original behaviour everywhere this pattern lived.

// ref / nextTick are auto-imported by Nuxt — do not import them here.

export function useInlineRename(onCommit: (value: string) => void) {
  // Whether the input is currently shown in place of the label.
  const editing = ref(false)
  // The live, editable copy of the text while editing.
  const draft = ref('')
  // Bound to the rendered <input> so we can focus + select it on open.
  const inputRef = ref<HTMLInputElement | null>(null)

  // Begin editing from the current value: seed the draft, swap to the input,
  // then (after the input has rendered) focus it and select its contents so
  // the user can immediately type over the existing text.
  function start(current: string) {
    draft.value = current
    editing.value = true
    nextTick(() => {
      inputRef.value?.focus()
      inputRef.value?.select()
    })
  }

  // Confirm the edit. Always leave edit mode; only call back when the trimmed
  // value is non-empty so renames can't blank out a label.
  function commit() {
    editing.value = false
    const next = draft.value.trim()
    if (next) onCommit(next)
  }

  // Abandon the edit with no side effects (e.g. Escape).
  function cancel() {
    editing.value = false
  }

  return { editing, draft, inputRef, start, commit, cancel }
}
