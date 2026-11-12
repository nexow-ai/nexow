// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { boxKeyAction, gripKeyAction, KEY_STEP_PX, KEY_STEP_BIG_PX } from '~/utils/dashboard/widgetKeyboard'

const key = (k: string, mods: Partial<{ shiftKey: boolean; altKey: boolean; ctrlKey: boolean; metaKey: boolean }> = {}) => ({
  key: k,
  shiftKey: false,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  ...mods
})

describe('boxKeyAction', () => {
  it('arrows move by a step, Shift by a big step', () => {
    expect(boxKeyAction(key('ArrowRight'))).toEqual({ kind: 'move', dx: KEY_STEP_PX, dy: 0 })
    expect(boxKeyAction(key('ArrowUp', { shiftKey: true }))).toEqual({ kind: 'move', dx: 0, dy: -KEY_STEP_BIG_PX })
  })

  it('Alt+arrows resize from the bottom-right corner', () => {
    expect(boxKeyAction(key('ArrowLeft', { altKey: true }))).toEqual({ kind: 'resize', edge: 'bottom-right', dx: -KEY_STEP_PX, dy: 0 })
    expect(boxKeyAction(key('ArrowDown', { altKey: true, shiftKey: true }))).toEqual({ kind: 'resize', edge: 'bottom-right', dx: 0, dy: KEY_STEP_BIG_PX })
  })

  it('Shift+F10 and the ContextMenu key open the menu', () => {
    expect(boxKeyAction(key('F10', { shiftKey: true }))).toEqual({ kind: 'menu' })
    expect(boxKeyAction(key('ContextMenu'))).toEqual({ kind: 'menu' })
    expect(boxKeyAction(key('F10'))).toBeNull()
  })

  it('Enter / Space pick this box only while a link pick is waiting', () => {
    expect(boxKeyAction(key('Enter'), true)).toEqual({ kind: 'pick' })
    expect(boxKeyAction(key(' '), true)).toEqual({ kind: 'pick' })
    expect(boxKeyAction(key('Enter'), false)).toBeNull()
  })

  it('never claims Ctrl / Cmd chords or unrelated keys', () => {
    expect(boxKeyAction(key('ArrowRight', { ctrlKey: true }))).toBeNull()
    expect(boxKeyAction(key('ArrowRight', { metaKey: true }))).toBeNull()
    expect(boxKeyAction(key('a'))).toBeNull()
  })
})

describe('gripKeyAction', () => {
  it('an edge grip only moves along its own axis', () => {
    expect(gripKeyAction(key('ArrowUp'), 'top')).toEqual({ kind: 'resize', edge: 'top', dx: 0, dy: -KEY_STEP_PX })
    expect(gripKeyAction(key('ArrowLeft'), 'top')).toBeNull()
    expect(gripKeyAction(key('ArrowRight', { shiftKey: true }), 'left')).toEqual({ kind: 'resize', edge: 'left', dx: KEY_STEP_BIG_PX, dy: 0 })
    expect(gripKeyAction(key('ArrowDown'), 'right')).toBeNull()
  })

  it('a corner grip takes both axes', () => {
    expect(gripKeyAction(key('ArrowDown'), 'top-left')).toEqual({ kind: 'resize', edge: 'top-left', dx: 0, dy: KEY_STEP_PX })
    expect(gripKeyAction(key('ArrowLeft'), 'bottom-right')).toEqual({ kind: 'resize', edge: 'bottom-right', dx: -KEY_STEP_PX, dy: 0 })
  })

  it('ignores modified arrows', () => {
    expect(gripKeyAction(key('ArrowUp', { altKey: true }), 'top')).toBeNull()
    expect(gripKeyAction(key('ArrowUp', { ctrlKey: true }), 'top')).toBeNull()
  })
})
