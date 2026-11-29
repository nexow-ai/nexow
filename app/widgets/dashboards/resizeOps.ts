// Resize gestures of the useDashboards facade: the cascading top-level resize (free
// widgets + groups), its gesture start/end, and the shaped-preset reshape (the
// handset). Built by createResizeOps(ctx) inside useDashboards().
import {
  BORDER_MERGE_PX,
  cascadeResizeEdge,
  MIN_PX,
  PHONE_REAL_PX,
  presetAspect,
  resizeScreenBounds,
  shapeSize,
  type PxRect,
  type SizePreset
} from '~/utils/dashboard/layout'
import { isPhoneViewport } from '~/composables/ui-chrome/usePhoneLayout'
import { canvasScrollEnabled, topLevelGeom, windowIds } from '~/utils/dashboard/tree'
import type { Dashboard, TopGeom } from '~/widgets/dashboards/types'

// Snapshot of the top-level layout (free widgets + groups) taken when a resize
// gesture starts, so every frame's cascade is computed against the gesture's
// origin (no drift). `itemId` is the widget OR group being resized.
let resizeSnapshot: { dashboardId: string; itemId: string; items: TopGeom[] } | null = null

export interface ResizeOpsCtx {
  getDashboard: (id?: string) => Dashboard | undefined
  bounds: () => { w: number; h: number }
  beginGesture: () => void
  endGesture: () => void
  makeRoomFor: (dashboardId: string, boxId: string, prefer?: 'x' | 'y' | null, opts?: { snapshot?: boolean }) => void
}

export function createResizeOps(ctx: ResizeOpsCtx) {
  const { getDashboard, bounds, beginGesture, endGesture, makeRoomFor } = ctx

  function startResize(dashboardId: string, itemId: string) {
    beginGesture()
    const d = getDashboard(dashboardId)
    if (!d) return
    resizeSnapshot = { dashboardId, itemId, items: topLevelGeom(d) }
  }

  function endResize() {
    endGesture()
    resizeSnapshot = null
  }

  /**
   * Resize a canvas-level item (free widget OR group) with cascading push, then
   * write the result back to whichever it is. The cascade runs over the
   * top-level set (free widgets + groups); group members are never part of it.
   */
  function resizeItem(
    dashboardId: string,
    itemId: string,
    desiredW: number,
    desiredH: number,
    fromLeft = false,
    fromTop = false
  ) {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return
    const b = bounds()
    if (!b.w || !b.h) return
    // A hand resize is an arrangement (see Dashboard.handArranged).
    d.handArranged = true
    const screen = resizeScreenBounds(b, { allowX: canvasScrollEnabled(d.allowXScroll), allowY: canvasScrollEnabled(d.allowYScroll) })
    const windows = windowIds(d)
    // A window resizes over whatever is underneath; neighbours stay put.
    if (windows.has(itemId)) {
      const self = d.widgets.find((x) => x.id === itemId && !x.groupId)
      if (!self) return
      const fw = Math.max(MIN_PX.w, desiredW) / b.w
      const fh = Math.max(MIN_PX.h, desiredH) / b.h
      const right = self.fx + self.fw
      const bottom = self.fy + self.fh
      Object.assign(self, {
        fx: fromLeft ? right - fw : self.fx,
        fy: fromTop ? bottom - fh : self.fy,
        fw,
        fh
      })
      return
    }
    // Compute against the gesture's starting layout so the cascade is stable
    // across frames (the "fixed" far edges don't drift as items move).
    // Windows are left out: they aren't tiles, so a resize must neither push
    // them nor refuse because it grew underneath one.
    const base = resizeSnapshot && resizeSnapshot.itemId === itemId ? resizeSnapshot.items : topLevelGeom(d)
    const rects: PxRect[] = base
      .filter((it) => !windows.has(it.id))
      .map((it) => ({
        id: it.id,
        x: it.fx * b.w,
        y: it.fy * b.h,
        w: it.fw * b.w,
        h: it.fh * b.h
      }))
    // Push neighbours from whichever edge is dragged (fromLeft/fromTop pick the
    // fixed corner), overlapping them by 1px so borders merge into a single seam
    // (matching the drag magnet) instead of a doubled 2px divider.
    const result = cascadeResizeEdge(rects, itemId, desiredW, desiredH, screen, {
      fromLeft,
      fromTop,
      merge: BORDER_MERGE_PX
    })
    if (!result) return
    const groups = d.groups ?? []
    for (const [id, r] of result) {
      const frac = { fx: r.x / b.w, fy: r.y / b.h, fw: r.w / b.w, fh: r.h / b.h }
      const w = d.widgets.find((x) => x.id === id && !x.groupId)
      if (w) {
        Object.assign(w, frac)
        continue
      }
      const g = groups.find((x) => x.id === id)
      if (g) Object.assign(g, frac)
    }
  }

  /** Header strip + the box borders, in px — what sits above a widget's body. */
  const BOX_CHROME_PX = 30

  /**
   * Reshape a free widget to a shaped preset (the handset). Two fits:
   *
   *   * `lifeSize` (default) — creating a Phone element and its "Fit to phone
   *     size" menu item. The BODY becomes PHONE_REAL_PX, shrunk only when the
   *     canvas itself is too small, whatever size the box was before: a phone is
   *     meant to look like a phone. The box slides up/left if life size would run
   *     off the canvas, and whatever it now overlaps is shoved aside with the same
   *     makeRoom a drop uses — the box itself is pinned.
   *   * `box` — the snap at the end of a hand resize. The handset that fits INSIDE
   *     the size the user just dragged to, top-left fixed, through the resize
   *     cascade; springing back to life size would undo the resize.
   *
   * Width never drops below MIN_PX and the height is re-derived from the final
   * width, so the shape survives the clamp. One undo step: the action opens its
   * own gesture unless the caller is already inside one (`withinGesture`).
   *
   * No-op for a group member (its fractions are group-relative), a locked board,
   * and the phone-class viewport (the reflow layout owns heights there).
   */
  function reshapeWidgetToPreset(
    dashboardId: string | undefined,
    widgetId: string,
    preset: SizePreset = 'phone',
    opts: { withinGesture?: boolean; fit?: 'lifeSize' | 'box' } = {}
  ): boolean {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return false
    const w = d.widgets.find((x) => x.id === widgetId)
    if (!w || w.groupId) return false
    if (isPhoneViewport()) return false
    const aspect = presetAspect(preset)
    if (!aspect) return false
    const b = bounds()
    if (!b.w || !b.h) return false
    // A phone's header floats over the handset (WidgetBox phoneOnly): no strip above it.
    const chrome = w.headerHidden || preset === 'phone' ? 0 : BOX_CHROME_PX
    const fit = opts.fit ?? 'lifeSize'
    const gesture = !opts.withinGesture

    if (fit === 'box') {
      const cur = { w: w.fw * b.w, h: w.fh * b.h }
      const body = shapeSize(preset, {
        w: Math.min(Math.max(MIN_PX.w, cur.w), b.w),
        h: Math.min(Math.max(MIN_PX.h, cur.h - chrome), b.h - chrome)
      })
      const width = Math.max(MIN_PX.w, body.w)
      const height = (width === body.w ? body.h : Math.round(width / aspect)) + chrome
      if (gesture) startResize(d.id, widgetId)
      resizeItem(d.id, widgetId, width, height)
      if (gesture) endResize()
      return true
    }

    // Life size, bounded by the canvas (a scrollable axis does not bound it).
    const body = shapeSize(preset, {
      w: Math.min(PHONE_REAL_PX.w, d.allowXScroll ? PHONE_REAL_PX.w : b.w),
      h: Math.min(PHONE_REAL_PX.h, d.allowYScroll ? PHONE_REAL_PX.h : b.h - chrome)
    })
    const width = Math.max(MIN_PX.w, body.w)
    // shapeSize already fitted the body height; re-deriving it from a rounded
    // width can land a pixel past the limit. Only the MIN_PX bump needs a re-derive.
    const height = (width === body.w ? body.h : Math.round(width / aspect)) + chrome
    const x = w.fx * b.w
    const y = w.fy * b.h
    const nx = Math.max(0, d.allowXScroll ? x : Math.min(x, b.w - width))
    const ny = Math.max(0, d.allowYScroll ? y : Math.min(y, b.h - height))
    if (gesture) beginGesture()
    // A hand-made arrangement, like any resize (see Dashboard.handArranged).
    d.handArranged = true
    Object.assign(w, { fx: nx / b.w, fy: ny / b.h, fw: width / b.w, fh: height / b.h })
    makeRoomFor(d.id, widgetId, null)
    if (gesture) endGesture()
    return true
  }

  /** Resize a free widget (back-compat name; delegates to the top-level cascade). */
  function resizeWidget(
    dashboardId: string,
    widgetId: string,
    desiredW: number,
    desiredH: number,
    fromLeft = false,
    fromTop = false
  ) {
    resizeItem(dashboardId, widgetId, desiredW, desiredH, fromLeft, fromTop)
  }

  /** Resize a group box (cascades against other free widgets + groups). */
  function resizeGroup(
    dashboardId: string,
    groupId: string,
    desiredW: number,
    desiredH: number,
    fromLeft = false,
    fromTop = false
  ) {
    resizeItem(dashboardId, groupId, desiredW, desiredH, fromLeft, fromTop)
  }

  return { startResize, endResize, reshapeWidgetToPreset, resizeWidget, resizeGroup }
}
