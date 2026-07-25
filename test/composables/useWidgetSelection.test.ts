import { describe, it, expect, beforeEach } from 'vitest'
import { useWidgetSelection } from '~/composables/widgets/useWidgetSelection'

describe('useWidgetSelection', () => {
  beforeEach(() => useWidgetSelection().clear())

  it('toggles ids in and out, tracks has(), and clears', () => {
    const s = useWidgetSelection()
    expect(s.has('a')).toBe(false)
    s.toggle('a')
    expect(s.has('a')).toBe(true)
    s.toggle('a')
    expect(s.has('a')).toBe(false)

    s.add('a')
    s.add('a') // idempotent
    s.add('b')
    expect(s.selectedIds.value).toEqual(['a', 'b'])
    s.clear()
    expect(s.selectedIds.value).toEqual([])
  })

  it('isMulti is true only with two or more selected', () => {
    const s = useWidgetSelection()
    expect(s.isMulti.value).toBe(false)
    s.add('a')
    expect(s.isMulti.value).toBe(false)
    s.add('b')
    expect(s.isMulti.value).toBe(true)
  })

  it('start enters selecting mode seeded with the widget; clear exits', () => {
    const s = useWidgetSelection()
    expect(s.selecting.value).toBe(false)
    s.start('a')
    expect(s.selecting.value).toBe(true)
    expect(s.has('a')).toBe(true)
    // The toast shows while selecting even before a 2nd widget is picked.
    expect(s.active.value).toBe(true)
    expect(s.isMulti.value).toBe(false)
    s.clear()
    expect(s.selecting.value).toBe(false)
    expect(s.selectedIds.value).toEqual([])
  })

  it('start replaces any prior selection and sets the mode', () => {
    const s = useWidgetSelection()
    s.add('a')
    s.add('b')
    s.start('c', 'join')
    expect(s.selecting.value).toBe(true)
    expect(s.mode.value).toBe('join')
    expect(s.selectedIds.value).toEqual(['c'])
  })

  it('active is true with ≥2 selected even outside selecting mode (shift-click path)', () => {
    const s = useWidgetSelection()
    s.add('a')
    expect(s.active.value).toBe(false)
    s.add('b')
    expect(s.active.value).toBe(true)
  })
})
