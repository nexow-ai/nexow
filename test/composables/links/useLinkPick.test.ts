import { describe, expect, it, beforeEach } from 'vitest'
import { useLinkPick } from '~/composables/links/useLinkPick'

// Two gestures share this state machine: the context-menu "Link to…" (no live
// line) and a drag off the widget's bottom rhombus (live line). Both end with
// the SOURCE box seeing (sourceId === me && targetId) and opening its Links tab.
describe('useLinkPick', () => {
  beforeEach(() => {
    useLinkPick().reset()
  })

  it('starts a menu pick without entering drag mode', () => {
    const pick = useLinkPick()
    pick.start('a')

    expect(pick.sourceId.value).toBe('a')
    expect(pick.targetId.value).toBeNull()
    expect(pick.dragging.value).toBe(false)
  })

  it('starts a rhombus drag with the line seeded at the pointer', () => {
    const pick = useLinkPick()
    pick.startDrag('a', 10, 20)

    expect(pick.sourceId.value).toBe('a')
    expect(pick.dragging.value).toBe(true)
    expect(pick.pointer.value).toEqual({ x: 10, y: 20 })

    pick.movePointer(30, 40)
    expect(pick.pointer.value).toEqual({ x: 30, y: 40 })
  })

  // Starting a SECOND pick must drop the first one's pending target, or the new
  // source would immediately consume a target it never chose.
  it('clears a stale target when a new pick begins', () => {
    const pick = useLinkPick()
    pick.start('a')
    pick.choose('b')
    expect(pick.targetId.value).toBe('b')

    pick.start('c')
    expect(pick.targetId.value).toBeNull()

    pick.choose('b')
    pick.startDrag('d', 0, 0)
    expect(pick.targetId.value).toBeNull()
  })

  it('refuses to link a widget to itself', () => {
    const pick = useLinkPick()
    pick.start('a')
    pick.choose('a')
    expect(pick.targetId.value).toBeNull()
  })

  it('ignores a target when no pick is active', () => {
    const pick = useLinkPick()
    pick.choose('b')
    expect(pick.targetId.value).toBeNull()
  })

  // Dropping the rhombus onto a target ends the DRAG but leaves the pick
  // pending — the source box is what consumes it, on its own watcher tick.
  it('endDrag keeps the pending pick alive for the source to consume', () => {
    const pick = useLinkPick()
    pick.startDrag('a', 0, 0)
    pick.choose('b')
    pick.endDrag()

    expect(pick.dragging.value).toBe(false)
    expect(pick.sourceId.value).toBe('a')
    expect(pick.targetId.value).toBe('b')
  })

  it('reset aborts everything', () => {
    const pick = useLinkPick()
    pick.startDrag('a', 5, 5)
    pick.choose('b')
    pick.reset()

    expect(pick.sourceId.value).toBeNull()
    expect(pick.targetId.value).toBeNull()
    expect(pick.dragging.value).toBe(false)
  })

  it('shares state across instances so any widget can join the pick', () => {
    useLinkPick().start('a')
    expect(useLinkPick().sourceId.value).toBe('a')
  })
})
