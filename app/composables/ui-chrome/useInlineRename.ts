// useInlineRename — the shared state machine behind the "double-click a label to
// rename it" interaction. It replaces the hand-rolled editing/draft/inputRef +
// focus-and-select + commit-on-enter/blur, cancel-on-esc logic that was copied
// into WidgetBox.vue (widget title), HeaderBar.vue (screen tab rename) and
// LibraryPanel.vue (row rename).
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

/** Marks the name field of a rename that opens in a popover or dialog, for `selectRenameField`. */
export const RENAME_FIELD_ATTR = 'data-rename-field'

// The popover/dialog flavour of the same contract (screen tabs, workspace rail, the
// theme name dialog): wire it to the content's `onOpenAutoFocus`. Left alone, the
// overlay focuses its FIRST focusable — the letter box, the dialog's Esc button — and
// the name's own autofocus then drops a bare caret at the end of the name, so a
// double-click to rename still took another click before the old name could be typed
// over. This takes the open-focus over and lands on the name with all of it selected.
// No marked field → the overlay keeps its default.
export function selectRenameField(e: Event) {
  const scope = e.target
  const field = scope instanceof Element
    ? scope.querySelector<HTMLInputElement>(`input[${RENAME_FIELD_ATTR}]`)
    : null
  if (!field) return
  e.preventDefault()
  field.focus({ preventScroll: true })
  field.select()
}
