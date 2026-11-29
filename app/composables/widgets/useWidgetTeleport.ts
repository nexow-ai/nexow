// Drag a widget OUT of its screen: pick the box up by its header and drop it on a
// screen tab or a workspace square to move it there.
//
// Moving a widget between screens used to be a two-panel errand (open the Library,
// find the On-canvas tree, drag the row onto another screen's node). The canvas
// gesture the user already knows — grab the header, drag — now reaches the chrome
// too, so "put this on the other screen" is one continuous motion.
//
// Why a hit-tested registry instead of dragenter/dragleave: the canvas drag uses
// POINTER events with setPointerCapture (plus a full-screen shield above the widget
// iframes), so no hover event ever reaches a tab. The tabs and rail squares instead
// register their elements here, and each pointer move rect-tests them — immune to
// both pointer capture and any overlay in between.
import type { ComponentPublicInstance } from 'vue'

export type TeleportZoneKind = 'screen' | 'workspace'

export interface TeleportTarget {
  kind: TeleportZoneKind
  targetId: string
}

interface TeleportZone extends TeleportTarget {
  el: HTMLElement
}

// Client-only DOM registry (elements aren't reactive state), keyed `<kind>:<id>`.
const zones = new Map<string, TeleportZone>()

// Stable per-zone ref callbacks. A fresh closure per render would make Vue unset
// (null) and re-set the ref on every patch — including the re-renders the drop
// highlight itself causes — so the registry would churn mid-gesture.
const zoneRefs = new Map<string, (el: Element | ComponentPublicInstance | null) => void>()

// Grow each zone's hit rect a little: tabs are ~22px tall and the pointer is
// carrying a whole widget, so an exact rect reads as fussy.
const ZONE_PAD = 6

export function useWidgetTeleport() {
  /** Widget id currently being dragged with the teleport gesture armed. */
  const dragging = useState<string | null>('nexow-widget-teleport', () => null)
  /** The zone under the pointer right now (drives the drop highlight). */
  const hovered = useState<TeleportTarget | null>('nexow-widget-teleport-over', () => null)
  /** Last pointer position of the drag (client px) — lets a collapsed list (the
   *  screen-tab "more" chip) spring open under a dragged widget. */
  const pointer = useState<{ x: number; y: number } | null>('nexow-widget-teleport-pointer', () => null)

  // Screens/workspaces the widget is ALREADY on never light up: dropping there is a
  // no-op, and a highlight that promises nothing is worse than none.
  const { activeId, activeWorkspaceId } = useDashboards()

  function registerZone(kind: TeleportZoneKind, targetId: string, el: HTMLElement) {
    zones.set(`${kind}:${targetId}`, { kind, targetId, el })
  }

  function unregisterZone(kind: TeleportZoneKind, targetId: string) {
    zones.delete(`${kind}:${targetId}`)
  }

  /**
   * Template-ref helper for a `v-for` row: registers the element while it exists
   * and drops it when Vue passes null on unmount.
   */
  function zoneRef(kind: TeleportZoneKind, targetId: string) {
    const key = `${kind}:${targetId}`
    const cached = zoneRefs.get(key)
    if (cached) return cached
    const fn = (el: Element | ComponentPublicInstance | null) => {
      const node = (el as ComponentPublicInstance | null)?.$el ?? el
      if (node instanceof HTMLElement) registerZone(kind, targetId, node)
      else {
        unregisterZone(kind, targetId)
        zoneRefs.delete(key)
      }
    }
    zoneRefs.set(key, fn)
    return fn
  }

  function hitTest(clientX: number, clientY: number): TeleportTarget | null {
    let workspaceHit: TeleportTarget | null = null
    for (const zone of zones.values()) {
      if (zone.kind === 'screen' && zone.targetId === activeId.value) continue
      if (zone.kind === 'workspace' && zone.targetId === activeWorkspaceId.value) continue
      // A detached element (its owner unmounted without clearing) measures 0×0 and
      // can never contain the pointer, so it self-excludes.
      const r = zone.el.getBoundingClientRect()
      if (
        clientX < r.left - ZONE_PAD ||
        clientX > r.right + ZONE_PAD ||
        clientY < r.top - ZONE_PAD ||
        clientY > r.bottom + ZONE_PAD
      ) continue
      // Screens win: the tab strip is the more specific target, and a rail square
      // never overlaps it anyway.
      if (zone.kind === 'screen') return { kind: 'screen', targetId: zone.targetId }
      workspaceHit = { kind: 'workspace', targetId: zone.targetId }
    }
    return workspaceHit
  }

  /** Arm the gesture for a widget drag (called once when the drag starts). */
  function begin(widgetId: string) {
    dragging.value = widgetId
    hovered.value = null
    pointer.value = null
  }

  /** Resolve the zone under the pointer; call on every drag move. */
  function move(clientX: number, clientY: number) {
    if (!dragging.value) return
    pointer.value = { x: clientX, y: clientY }
    const next = hitTest(clientX, clientY)
    const cur = hovered.value
    if (next?.kind === cur?.kind && next?.targetId === cur?.targetId) return
    hovered.value = next
  }

  /** End the gesture, returning the zone to drop into (null = plain canvas move). */
  function drop(): TeleportTarget | null {
    const target = hovered.value
    dragging.value = null
    hovered.value = null
    pointer.value = null
    return target
  }

  function cancel() {
    dragging.value = null
    hovered.value = null
    pointer.value = null
  }

  /** True while the pointer is parked on any drop zone (the box stops following). */
  function hovering(): boolean {
    return !!hovered.value
  }

  /** Is THIS zone the current drop target? (drives the tab / square highlight) */
  function isOver(kind: TeleportZoneKind, targetId: string): boolean {
    return hovered.value?.kind === kind && hovered.value.targetId === targetId
  }

  return {
    dragging,
    hovered,
    pointer,
    registerZone,
    unregisterZone,
    zoneRef,
    begin,
    move,
    drop,
    cancel,
    hovering,
    isOver
  }
}
