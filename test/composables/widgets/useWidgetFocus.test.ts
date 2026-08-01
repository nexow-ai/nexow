import { describe, expect, it, vi, beforeEach } from 'vitest'
import { useWidgetFocus, type WidgetAction } from '~/composables/widgets/useWidgetFocus'

// The keyboard-shortcut layer dispatches an ABSTRACT action ('toggle-lock') and
// the focused widget's own box decides what that means. The registry is
// module-level, so registration outlives any single composable instance —
// unregister on unmount is what keeps a dead box from answering.
describe('useWidgetFocus', () => {
  beforeEach(() => {
    const { focusedWidgetId, unregisterHandler } = useWidgetFocus()
    focusedWidgetId.value = null
    for (const id of ['w1', 'w2']) unregisterHandler(id)
  })

  it('routes an action to the focused widget only', () => {
    const focus = useWidgetFocus()
    const one = vi.fn<(a: WidgetAction) => void>()
    const two = vi.fn<(a: WidgetAction) => void>()
    focus.registerHandler('w1', one)
    focus.registerHandler('w2', two)

    focus.focusedWidgetId.value = 'w2'
    focus.dispatchAction('toggle-lock')

    expect(two).toHaveBeenCalledWith('toggle-lock')
    expect(one).not.toHaveBeenCalled()
  })

  it('is a no-op when nothing is focused', () => {
    const focus = useWidgetFocus()
    const handler = vi.fn<(a: WidgetAction) => void>()
    focus.registerHandler('w1', handler)

    focus.focusedWidgetId.value = null
    focus.dispatchAction('remove')

    expect(handler).not.toHaveBeenCalled()
  })

  // A widget can stay "focused" for a beat after its box unmounts (the id lives
  // in useState, the handler in the box). Dispatching then must not throw.
  it('is a no-op when the focused widget has unregistered', () => {
    const focus = useWidgetFocus()
    const handler = vi.fn<(a: WidgetAction) => void>()
    focus.registerHandler('w1', handler)
    focus.focusedWidgetId.value = 'w1'

    focus.unregisterHandler('w1')
    expect(() => focus.dispatchAction('toggle-maximize')).not.toThrow()
    expect(handler).not.toHaveBeenCalled()
  })

  it('re-registering replaces the handler, so a remounted box wins', () => {
    const focus = useWidgetFocus()
    const stale = vi.fn<(a: WidgetAction) => void>()
    const fresh = vi.fn<(a: WidgetAction) => void>()
    focus.registerHandler('w1', stale)
    focus.registerHandler('w1', fresh)

    focus.focusedWidgetId.value = 'w1'
    focus.dispatchAction('toggle-edit')

    expect(fresh).toHaveBeenCalledWith('toggle-edit')
    expect(stale).not.toHaveBeenCalled()
  })

  it('shares the focused id across composable instances', () => {
    useWidgetFocus().focusedWidgetId.value = 'w1'
    expect(useWidgetFocus().focusedWidgetId.value).toBe('w1')
  })
})
