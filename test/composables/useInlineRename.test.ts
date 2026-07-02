import { describe, it, expect, vi } from 'vitest'
import { useInlineRename } from '~/composables/ui-chrome/useInlineRename'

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
