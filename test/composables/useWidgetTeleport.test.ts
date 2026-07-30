import { describe, it, expect, beforeEach } from 'vitest'
import { useWidgetTeleport } from '~/composables/widgets/useWidgetTeleport'
import { useDashboards } from '~/composables/widgets/useDashboards'

// The teleport registry is what turns "drag a widget onto a screen tab" into a
// resolved drop target. It hit-tests rects rather than listening for hover, because
// the canvas drag captures the pointer — so these tests are about the geometry math
// and the "never offer where it already is" rule, not about DOM events.

/** A fake zone element with a fixed rect (happy-dom returns zeroes otherwise). */
function zoneEl(rect: { left: number; top: number; right: number; bottom: number }): HTMLElement {
  const el = document.createElement('div')
  el.getBoundingClientRect = () =>
    ({
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      width: rect.right - rect.left,
      height: rect.bottom - rect.top,
      x: rect.left,
      y: rect.top,
      toJSON: () => ({})
    }) as DOMRect
  return el
}

describe('useWidgetTeleport', () => {
  let teleport: ReturnType<typeof useWidgetTeleport>

  beforeEach(() => {
    teleport = useWidgetTeleport()
    teleport.cancel()
    // Clear anything a previous test registered (module-level registry).
    for (const kind of ['screen', 'workspace'] as const) {
      for (const id of ['s1', 's2', 'w1', 'w2', 'active-screen', 'active-ws']) {
        teleport.unregisterZone(kind, id)
      }
    }
  })

  it('resolves the zone under the pointer only while a drag is armed', () => {
    teleport.registerZone('screen', 's1', zoneEl({ left: 0, top: 0, right: 100, bottom: 24 }))

    // Not dragging: moves are ignored outright.
    teleport.move(50, 12)
    expect(teleport.hovered.value).toBeNull()

    teleport.begin('widget-a')
    teleport.move(50, 12)
    expect(teleport.hovered.value).toEqual({ kind: 'screen', targetId: 's1' })
    expect(teleport.hovering()).toBe(true)
    expect(teleport.isOver('screen', 's1')).toBe(true)
  })

  it('clears the target when the pointer leaves every zone', () => {
    teleport.registerZone('screen', 's1', zoneEl({ left: 0, top: 0, right: 100, bottom: 24 }))
    teleport.begin('widget-a')
    teleport.move(50, 12)
    expect(teleport.hovering()).toBe(true)

    teleport.move(400, 400)
    expect(teleport.hovered.value).toBeNull()
    expect(teleport.hovering()).toBe(false)
  })

  it('forgives a near miss just outside the zone', () => {
    teleport.registerZone('screen', 's1', zoneEl({ left: 0, top: 0, right: 100, bottom: 24 }))
    teleport.begin('widget-a')
    // 4px below the tab: within the padding, so it still counts.
    teleport.move(50, 28)
    expect(teleport.isOver('screen', 's1')).toBe(true)
    // 20px below: a genuine miss.
    teleport.move(50, 44)
    expect(teleport.hovered.value).toBeNull()
  })

  it('never offers the screen or workspace the widget is already on', () => {
    const { activeId, activeWorkspaceId } = useDashboards()
    teleport.registerZone('screen', activeId.value, zoneEl({ left: 0, top: 0, right: 100, bottom: 24 }))
    teleport.registerZone('workspace', activeWorkspaceId.value, zoneEl({ left: 0, top: 40, right: 32, bottom: 72 }))

    teleport.begin('widget-a')
    teleport.move(50, 12)
    expect(teleport.hovered.value).toBeNull()
    teleport.move(16, 56)
    expect(teleport.hovered.value).toBeNull()

    teleport.unregisterZone('screen', activeId.value)
    teleport.unregisterZone('workspace', activeWorkspaceId.value)
  })

  it('prefers a screen tab over an overlapping workspace square', () => {
    teleport.registerZone('workspace', 'w1', zoneEl({ left: 0, top: 0, right: 100, bottom: 24 }))
    teleport.registerZone('screen', 's1', zoneEl({ left: 0, top: 0, right: 100, bottom: 24 }))
    teleport.begin('widget-a')
    teleport.move(50, 12)
    expect(teleport.hovered.value).toEqual({ kind: 'screen', targetId: 's1' })
  })

  it('drop returns the target once and disarms the gesture', () => {
    teleport.registerZone('workspace', 'w1', zoneEl({ left: 0, top: 0, right: 32, bottom: 32 }))
    teleport.begin('widget-a')
    teleport.move(16, 16)

    expect(teleport.drop()).toEqual({ kind: 'workspace', targetId: 'w1' })
    expect(teleport.dragging.value).toBeNull()
    expect(teleport.hovered.value).toBeNull()
    // A second drop has nothing left to give.
    expect(teleport.drop()).toBeNull()
  })

  it('drop over empty space returns null so the canvas move stands', () => {
    teleport.registerZone('screen', 's1', zoneEl({ left: 0, top: 0, right: 100, bottom: 24 }))
    teleport.begin('widget-a')
    teleport.move(500, 500)
    expect(teleport.drop()).toBeNull()
  })

  it('an unregistered zone stops being a target', () => {
    teleport.registerZone('screen', 's1', zoneEl({ left: 0, top: 0, right: 100, bottom: 24 }))
    teleport.begin('widget-a')
    teleport.move(50, 12)
    expect(teleport.hovering()).toBe(true)

    teleport.unregisterZone('screen', 's1')
    teleport.move(50, 12)
    expect(teleport.hovered.value).toBeNull()
  })

  it('zoneRef registers on mount, unregisters on unmount, and is stable per zone', () => {
    const ref1 = teleport.zoneRef('screen', 's2')
    // Same zone → same callback, so Vue never churns the registry between renders.
    expect(teleport.zoneRef('screen', 's2')).toBe(ref1)

    ref1(zoneEl({ left: 0, top: 0, right: 60, bottom: 20 }))
    teleport.begin('widget-a')
    teleport.move(30, 10)
    expect(teleport.isOver('screen', 's2')).toBe(true)

    ref1(null)
    teleport.move(30, 10)
    expect(teleport.hovered.value).toBeNull()
  })
})
