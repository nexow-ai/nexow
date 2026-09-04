import { describe, expect, it } from 'vitest'
import { useWidgetRerender } from '~/composables/widgets/useWidgetRerender'

describe('useWidgetRerender', () => {
  it('bumps one widget without touching the others', () => {
    const { rev, rerender } = useWidgetRerender()
    const beforeA = rev('a')
    const beforeB = rev('b')

    rerender('a')

    expect(rev('a')).toBe(beforeA + 1)
    expect(rev('b')).toBe(beforeB)
  })

  it('rerenderAll bumps every given id in one write', () => {
    const { rev, rerenderAll } = useWidgetRerender()
    const before = { a: rev('a'), b: rev('b'), c: rev('c') }

    rerenderAll(['a', 'c'])

    expect(rev('a')).toBe(before.a + 1)
    expect(rev('b')).toBe(before.b)
    expect(rev('c')).toBe(before.c + 1)
  })

  it('rerenderAll is a no-op on an empty list', () => {
    const { revs, rerenderAll } = useWidgetRerender()
    const snapshot = revs.value

    rerenderAll([])

    expect(revs.value).toBe(snapshot)
  })
})
