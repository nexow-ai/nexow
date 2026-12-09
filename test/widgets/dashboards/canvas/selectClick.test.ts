// @vitest-environment node
// Which press on a widget toggles it in the multi-selection: the platform's own
// "toggle one" modifier, plus Shift.

import { describe, it, expect } from 'vitest'
import { isSelectToggleClick } from '~/widgets/dashboards/canvas/selectClick'

const press = (over: Partial<{ shiftKey: boolean, metaKey: boolean, ctrlKey: boolean }> = {}) =>
  ({ shiftKey: false, metaKey: false, ctrlKey: false, ...over })

describe('isSelectToggleClick', () => {
  it('is not a plain click', () => {
    expect(isSelectToggleClick(press(), true)).toBe(false)
    expect(isSelectToggleClick(press(), false)).toBe(false)
  })

  it('is a Shift-click everywhere', () => {
    expect(isSelectToggleClick(press({ shiftKey: true }), true)).toBe(true)
    expect(isSelectToggleClick(press({ shiftKey: true }), false)).toBe(true)
  })

  it('is a ⌘-click on a Mac', () => {
    expect(isSelectToggleClick(press({ metaKey: true }), true)).toBe(true)
  })

  // macOS turns Ctrl-click into a right-click: it opens the widget's menu.
  it('is not a Ctrl-click on a Mac', () => {
    expect(isSelectToggleClick(press({ ctrlKey: true }), true)).toBe(false)
  })

  it('is a Ctrl-click off the Mac, where the Windows key is not', () => {
    expect(isSelectToggleClick(press({ ctrlKey: true }), false)).toBe(true)
    expect(isSelectToggleClick(press({ metaKey: true }), false)).toBe(false)
  })
})
