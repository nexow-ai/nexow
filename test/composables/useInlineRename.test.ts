import { describe, it, expect, vi } from 'vitest'
import { useInlineRename, selectRenameField, RENAME_FIELD_ATTR } from '~/composables/ui-chrome/useInlineRename'

describe('useInlineRename', () => {
  it('starts editing seeded with the current value', () => {
    const r = useInlineRename(vi.fn())
    expect(r.editing.value).toBe(false)
    r.start('hello')
    expect(r.editing.value).toBe(true)
    expect(r.draft.value).toBe('hello')
  })

  it('commits the trimmed, non-empty draft and stops editing', () => {
    const onCommit = vi.fn()
    const r = useInlineRename(onCommit)
    r.start('old')
    r.draft.value = '  new name  '
    r.commit()
    expect(onCommit).toHaveBeenCalledWith('new name')
    expect(r.editing.value).toBe(false)
  })

  it('does not commit an empty/whitespace draft', () => {
    const onCommit = vi.fn()
    const r = useInlineRename(onCommit)
    r.start('old')
    r.draft.value = '   '
    r.commit()
    expect(onCommit).not.toHaveBeenCalled()
    expect(r.editing.value).toBe(false)
  })

  it('cancel stops editing without committing', () => {
    const onCommit = vi.fn()
    const r = useInlineRename(onCommit)
    r.start('old')
    r.draft.value = 'changed'
    r.cancel()
    expect(onCommit).not.toHaveBeenCalled()
    expect(r.editing.value).toBe(false)
  })
})

// The popover renames (screen tabs, workspace rail) open with focus on the FIRST
// field — the letter box — unless this takes the open over.
describe('selectRenameField', () => {
  function popover(withMarkedField: boolean) {
    const root = document.createElement('div')
    const letter = document.createElement('input')
    letter.value = 'S'
    const name = document.createElement('input')
    name.value = 'Screen 1'
    if (withMarkedField) name.setAttribute(RENAME_FIELD_ATTR, '')
    root.append(letter, name)
    document.body.append(root)
    return { root, name }
  }

  function openEvent(root: Element) {
    const e = new CustomEvent('focusScope.autoFocusOnMount', { cancelable: true })
    root.dispatchEvent(e)
    selectRenameField(e)
    return e
  }

  it('focuses the name with all of it selected, and keeps the popover off its default focus', () => {
    const { root, name } = popover(true)
    const e = openEvent(root)

    expect(e.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(name)
    expect(name.selectionStart).toBe(0)
    expect(name.selectionEnd).toBe('Screen 1'.length)
    root.remove()
  })

  it('leaves the popover its default focus when nothing is marked as the name', () => {
    const { root } = popover(false)
    const e = openEvent(root)

    expect(e.defaultPrevented).toBe(false)
    root.remove()
  })
})
