// Screen-level layout operations of the useDashboards facade: declarative arrange,
// the auto-layout tidy, box swaps, the make-room shove after a drop, and the phone
// stack (mobileOrder / mobileFh). Built by createLayoutOps(ctx) inside useDashboards().
import {
  BORDER_MERGE_PX,
  makeRoom,
  MIN_PX,
  nearestFreeRect,
  orderFlowItems,
  resizeScreenBounds,
  type FracGeom
} from '~/utils/dashboard/layout'
import { clampCanvasZoom } from '~/utils/dashboard/zoom'
import { autoLayout, dockTiles, frameBesideBoard, isStandingBoard, zoomFrame, type LayoutBox, type LayoutStyle } from '~/utils/dashboard/autoLayout'
import { focusCanvas } from '~/widgets/dashboards/canvas/useCanvasViewport'
import { boardElementHasContent, type BoardElement } from '~/utils/dashboard/boardElement'
import { markArranging } from '~/composables/widgets/useLayoutChoreography'
import { canvasScrollEnabled, topLevelGeom, windowIds } from '~/utils/dashboard/tree'
import type { Dashboard, Group, Widget } from '~/widgets/dashboards/types'
import { applyMoves, type BoxMove } from '~/copilot/canvasArrange'

export interface LayoutOpsCtx {
  getDashboard: (id?: string) => Dashboard | undefined
  bounds: () => { w: number; h: number }
  snapshot: () => void
}

export function createLayoutOps(ctx: LayoutOpsCtx) {
  const { getDashboard, bounds, snapshot } = ctx

  /**
   * Apply a declarative layout (fractions of the canvas) to several free widgets
   * at once — one undo step, no cascade. Group members are skipped (their
   * fractions are group-relative). Sizes are clamped to the widget minimum and,
   * unless the matching scroll axis is enabled, positions are clamped to the
   * viewport. Returns how many widgets were actually moved.
   *
   * `gapless` (what the Copilot passes) treats the requested fractions as INTENT
   * rather than as final pixels: the reading order and the relative shapes are
   * taken from them, and the whole screen — including boxes the caller never
   * mentioned — is then re-tiled edge to edge by the same justified-rows engine
   * the toolbar's Arrange tool uses. A generated dashboard therefore can never
   * land with holes between the cards or one widget on top of another, however
   * approximate the numbers a model produced were. Off by default, because a
   * caller placing exact rects (a restore, a test fixture) means them literally.
   */
  function arrangeWidgets(
    items: { id: string; fx: number; fy: number; fw: number; fh: number }[],
    dashboardId?: string,
    opts?: { gapless?: boolean }
  ): number {
    const d = getDashboard(dashboardId)
    if (!d || d.locked || !items.length) return 0
    const b = bounds()
    const minW = MIN_PX.w / b.w
    const minH = MIN_PX.h / b.h
    const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi)
    const targets = items
      .map((it) => ({ it, w: d.widgets.find((w) => w.id === it.id && !w.groupId) }))
      // A window is outside the tiling: a compose must not yank it into a slot.
      .filter((t): t is { it: (typeof items)[number]; w: Widget } => !!t.w && !t.w.floating)
    if (!targets.length) return 0
    snapshot()
    for (const { it, w } of targets) {
      const fw = clamp(it.fw, minW, 1)
      const fh = clamp(it.fh, minH, 1)
      w.fw = fw
      w.fh = fh
      w.fx = canvasScrollEnabled(d.allowXScroll) ? Math.max(it.fx, 0) : clamp(it.fx, 0, 1 - fw)
      w.fy = canvasScrollEnabled(d.allowYScroll) ? Math.max(it.fy, 0) : clamp(it.fy, 0, 1 - fh)
    }
    // Re-tile from the intent just written. `snapshot: false` keeps the whole
    // arrangement a single undo step.
    if (opts?.gapless) applyAutoLayout('auto', d.id, { single: true, snapshot: false })
    return targets.length
  }

  /**
   * Write exact rect moves (Copilot's `arrange_canvas`) onto widgets, groups and board
   * elements of one screen: one undo step, glide animation, locked boxes untouched.
   * The screen counts as arranged by hand afterwards, so an automatic tidy won't undo it.
   */
  function applyArrangeMoves(moves: BoxMove[], dashboardId?: string): number {
    const d = getDashboard(dashboardId)
    if (!d || d.locked || !moves.length) return 0
    snapshot()
    const written = applyMoves(d, moves)
    if (written.length) {
      d.handArranged = true
      markArranging(written)
    }
    return written.length
  }

  /**
   * Tidy a screen into a gapless, full-bleed composition — the Copilot's
   * "compose the dashboard" step, run after it adds a widget so the canvas is
   * always a designed layout instead of a pile of preset slots.
   *
   * Unlike the toolbar tool this also fills a screen holding a SINGLE box, which
   * is the difference between one generated widget floating in a card-sized slot
   * and one generated widget that owns the screen.
   *
   * And unlike the toolbar tool it REFUSES a screen the user arranged by hand:
   * an automatic tidy is a helpful default on a screen nobody has composed, and
   * vandalism on one somebody did. `skipped` says which happened, so the Copilot
   * can tell the user their layout was left alone rather than silently adding a
   * widget into a gap. `force` is the explicit ask ("arrange my dashboard").
   */
  function tidyLayout(
    dashboardId?: string,
    opts?: { style?: LayoutStyle, force?: boolean }
  ): { moved: number, skipped: boolean } {
    const d = getDashboard(dashboardId)
    if (d?.handArranged && !opts?.force) return { moved: 0, skipped: true }
    return { moved: applyAutoLayout(opts?.style ?? 'auto', dashboardId, { single: true }), skipped: false }
  }

  /**
   * The toolbar's layout tool: re-arrange the whole screen into a balanced,
   * gapless composition. Every top-level box (free widget, group, or board
   * element — images, videos, notes, shapes…) is re-ordered in reading order
   * and re-sized to fill the canvas edge to edge; group members follow their
   * box for free (their fractions are group-relative). Individually locked
   * boxes stay exactly where they are and the rest are packed around them.
   * One undo step, no cascade. Returns how many boxes actually moved.
   */
  function applyAutoLayout(
    style: LayoutStyle = 'auto',
    dashboardId?: string,
    opts?: { single?: boolean; snapshot?: boolean }
  ): number {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return 0
    const free = d.widgets.filter((w) => !w.groupId)
    const groups = d.groups ?? []
    const all = d.boardElements ?? []
    // A standing board (a diagram, a map…) is left exactly as it is; the widgets are
    // composed in their own area clear of it. A few loose annotations still tile along.
    const standing = isStandingBoard(all)
    const board = standing ? [] : all
    // Collapsed tiles are lined up as a dock along the top of the screen instead
    // of going through the arranger, which would inflate each to MIN_PX and
    // quietly undo the collapse. A locked tile stays put like any locked box.
    const tiles: LayoutBox[] = free
      .filter((w) => w.tiled && !w.locked && !w.floating)
      .map((w) => ({ id: w.id, fx: w.fx, fy: w.fy, fw: w.fw, fh: w.fh, hidden: w.hidden }))
    const tileIds = new Set(tiles.map((t) => t.id))
    const boxes: LayoutBox[] = [
      // Windows overlay the composition; they are neither moved nor obstacles,
      // so the tiles underneath still meet edge to edge.
      ...free.filter((w) => !w.floating && !tileIds.has(w.id)).map((w) => ({ id: w.id, fx: w.fx, fy: w.fy, fw: w.fw, fh: w.fh, locked: w.locked || w.tiled, hidden: w.hidden })),
      ...groups.map((g) => ({ id: g.id, fx: g.fx, fy: g.fy, fw: g.fw, fh: g.fh, locked: g.locked })),
      ...board.map((e) => ({ id: e.id, fx: e.fx, fy: e.fy, fw: e.fw, fh: e.fh, locked: e.locked }))
    ]
    // The toolbar tool refuses a one-box screen (arranging it would just inflate a
    // single card the user sized by hand). The Copilot's tidy WANTS that: a screen
    // whose only widget it just generated should be filled by it, not framed by gaps.
    if (boxes.length + tiles.length < (opts?.single ? 1 : 2)) return 0

    const byId = new Map<string, Widget | Group | BoardElement>()
    for (const w of free) byId.set(w.id, w)
    for (const g of groups) byId.set(g.id, g)
    for (const e of board) byId.set(e.id, e)

    const same = (a: FracGeom, p: FracGeom) =>
      Math.abs(a.fx - p.fx) < 1e-4 && Math.abs(a.fy - p.fy) < 1e-4
      && Math.abs(a.fw - p.fw) < 1e-4 && Math.abs(a.fh - p.fh) < 1e-4

    // Composed into the canvas the screen SHOWS at its zoom — at 50% that runs to
    // twice the unzoomed viewport, at 200% to half of it — so the arrangement meets
    // all four corners the user is looking at, not the 100% frame.
    const { frame, beside } = frameBesideBoard(zoomFrame(clampCanvasZoom(d.zoom)), standing ? all : [])
    const dock = dockTiles(tiles, bounds(), frame)
    const moved = [...dock.placed, ...autoLayout(boxes, bounds(), style, dock.rest)].filter((p) => {
      const target = byId.get(p.id)
      return !!target && !same(target, p)
    })
    // Composing the screen hands the layout back: whatever the user had arranged
    // by hand is gone now, so automatic tidies are welcome again until they move
    // something themselves. This is the ONLY way to clear the flag, which makes
    // "Arrange layout" (or asking the Copilot to arrange) the discoverable reset.
    // Cleared BEFORE the no-op bail: a screen that already matches the composition
    // is composed, whether or not this call had to move anything to prove it.
    d.handArranged = false
    if (!moved.length) return 0

    if (opts?.snapshot !== false) snapshot()
    for (const p of moved) {
      Object.assign(byId.get(p.id)!, { fx: p.fx, fy: p.fy, fw: p.fw, fh: p.fh })
    }
    // Tell the canvas these boxes are gliding to a composed position, so they can
    // be painted as a choreographed arrangement rather than a silent jump.
    markArranging(moved.map((p) => p.id))
    // The widgets went beside the board, out of the first screen: show both.
    if (beside) focusCanvas(d.id)
    return moved.length
  }

  /**
   * Trade the canvas rects of two top-level boxes (free widget or group) — the
   * reflow (small-screen) arrange gesture: dropping box A onto box B swaps their
   * spots in the flow order AND in the free-canvas layout. Swapping whole rects
   * (position + size) can never create an overlap, so a phone rearrangement
   * always lands as a valid desktop layout. Individually locked boxes refuse.
   */
  function swapBoxes(dashboardId: string, aId: string, bId: string) {
    if (aId === bId) return
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return
    const find = (id: string): Widget | Group | undefined =>
      d.widgets.find((w) => w.id === id && !w.groupId) ?? (d.groups ?? []).find((g) => g.id === id)
    const a = find(aId)
    const b = find(bId)
    if (!a || !b || a.locked || b.locked) return
    // A window isn't a tile to trade places with — the drop that would have
    // swapped is refused by the gesture, and this is the same refusal.
    if ((a as Widget).floating || (b as Widget).floating) return
    snapshot()
    d.handArranged = true
    const tmp = { fx: a.fx, fy: a.fy, fw: a.fw, fh: a.fh }
    Object.assign(a, { fx: b.fx, fy: b.fy, fw: b.fw, fh: b.fh })
    Object.assign(b, tmp)
  }

  /**
   * Settle the free canvas after a drag drop: `boxId` KEEPS the spot the user
   * released it on, and every box it landed on top of is shoved out of the way,
   * the push cascading outward (see makeRoom).
   *
   * This is the other half of what makes the canvas drag free. The gesture itself
   * stopped treating neighbours as walls — you can carry a widget straight across
   * the screen — which means a drop routinely lands on occupied ground; this is
   * where that overlap is resolved, once, on release. Individually locked boxes
   * are pinned: a lock means "nothing rearranges this", including someone else's
   * drop. When the canvas is too packed to shove (or the only escape route is
   * through a locked box), only the dropped box moves, to the nearest free spot.
   *
   * `prefer` is the axis the drop travelled along, so a widget pushed sideways
   * pushes its row-mates sideways rather than dropping one out of the row to save
   * a handful of pixels.
   *
   * Windows are not part of this pass. Dropping one is a no-op here (it keeps
   * the overlap), and dropping a tile on top of one does not shove the window
   * or treat it as occupied ground.
   */
  function makeRoomFor(
    dashboardId: string,
    boxId: string,
    prefer: 'x' | 'y' | null = null,
    opts?: { snapshot?: boolean }
  ) {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return
    const windows = windowIds(d)
    // The dropped box is a window: the overlap is the point, so nothing moves.
    if (windows.has(boxId)) return
    const b = bounds()
    if (!b.w || !b.h) return
    const screen = resizeScreenBounds(b, { allowX: canvasScrollEnabled(d.allowXScroll), allowY: canvasScrollEnabled(d.allowYScroll) })
    const before = topLevelGeom(d)
      .filter((it) => !windows.has(it.id))
      .map((it) => ({
        id: it.id,
        x: it.fx * b.w,
        y: it.fy * b.h,
        w: it.fw * b.w,
        h: it.fh * b.h
      }))
    const groups = d.groups ?? []
    const immovable = [
      ...d.widgets.filter((w) => !w.groupId && w.locked),
      ...groups.filter((g) => g.locked)
    ].map((x) => x.id)

    let result = makeRoom(before, boxId, screen, { merge: BORDER_MERGE_PX, immovable, prefer })
    if (!result) {
      const slid = nearestFreeRect(before, boxId, screen, { merge: BORDER_MERGE_PX })
      // Nowhere on the canvas fits it: leave the drop as it landed rather than
      // yanking the widget somewhere the user didn't aim.
      if (!slid) return
      result = new Map([[boxId, slid]])
    }

    const origin = new Map(before.map((r) => [r.id, r]))
    const moved: string[] = []
    for (const [id, r] of result) {
      const was = origin.get(id)
      if (!was || (Math.abs(was.x - r.x) < 0.5 && Math.abs(was.y - r.y) < 0.5)) continue
      const frac = { fx: r.x / b.w, fy: r.y / b.h }
      const w = d.widgets.find((x) => x.id === id && !x.groupId)
      if (w) {
        Object.assign(w, frac)
        moved.push(id)
        continue
      }
      const g = groups.find((x) => x.id === id)
      if (g) {
        Object.assign(g, frac)
        moved.push(id)
      }
    }
    if (!moved.length) return
    // No-op inside the drag gesture that called this (it already snapshotted);
    // a programmatic caller still gets its own undo entry. `snapshot: false`
    // folds the shove into a caller that already snapshotted (leaving window mode).
    if (opts?.snapshot !== false) snapshot()
    d.handArranged = true
    // The dropped box was placed by hand — only the boxes it displaced should
    // read as "the screen rearranging itself" around it.
    markArranging(moved.filter((id) => id !== boxId))
  }

  /** Every box that takes a slot in the phone stack — free widgets, groups, and
   *  the board elements that carry content (photos, videos, notes; see
   *  boardElementHasContent) — in current stack order. Annotations belong in this
   *  list even though nothing drags them there: leave them out and the first swap
   *  writes a mobileOrder without them, which sends every photo on the screen to
   *  the bottom of the stack. */
  function mobileStack(d: Dashboard): string[] {
    const items = [
      ...d.widgets.filter((w) => !w.groupId).map((w) => ({ id: w.id, fx: w.fx, fy: w.fy, fw: w.fw, fh: w.fh })),
      ...(d.groups ?? []).map((g) => ({ id: g.id, fx: g.fx, fy: g.fy, fw: g.fw, fh: g.fh })),
      ...(d.boardElements ?? [])
        .filter(boardElementHasContent)
        .map((el) => ({ id: el.id, fx: el.fx, fy: el.fy, fw: el.fw, fh: el.fh }))
    ]
    return orderFlowItems(items, d.mobileOrder).map((it) => it.id)
  }

  /**
   * The phone twin of {@link swapBoxes}: trade two boxes' slots in the SMALL-SCREEN
   * stack only. Where swapBoxes rewrites canvas rects (and so changes what a
   * desktop shows), this writes nothing but `mobileOrder` — so a rearrangement
   * made on a phone survives, is visible on that phone, and leaves the desktop
   * layout its author designed completely untouched. Locked screens and locked
   * boxes refuse, exactly like the free-canvas gestures.
   */
  function swapMobileOrder(dashboardId: string, aId: string, bId: string) {
    if (aId === bId) return
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return
    // A stacked board element is a swap partner like any other box — on a phone
    // it is just another card in the column, so dropping a widget on it has to
    // trade slots rather than quietly do nothing.
    const find = (id: string): Widget | Group | BoardElement | undefined =>
      d.widgets.find((w) => w.id === id && !w.groupId)
      ?? (d.groups ?? []).find((g) => g.id === id)
      ?? (d.boardElements ?? []).find((el) => el.id === id && boardElementHasContent(el))
    const a = find(aId)
    const b = find(bId)
    if (!a || !b || a.locked || b.locked) return
    const stack = mobileStack(d)
    const ia = stack.indexOf(aId)
    const ib = stack.indexOf(bId)
    if (ia < 0 || ib < 0) return
    snapshot()
    stack[ia] = bId
    stack[ib] = aId
    d.mobileOrder = stack
  }

  /**
   * Commit a phone-side height for a canvas-level box (see Widget.mobileFh).
   * `null` clears the override so the box follows its canvas fraction again.
   */
  function setMobileHeight(dashboardId: string, boxId: string, fh: number | null) {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return
    const box: Widget | Group | undefined =
      d.widgets.find((w) => w.id === boxId && !w.groupId) ?? (d.groups ?? []).find((g) => g.id === boxId)
    if (!box || box.locked) return
    snapshot()
    if (fh === null || !(fh > 0)) delete box.mobileFh
    else box.mobileFh = fh
  }

  return { arrangeWidgets, applyArrangeMoves, tidyLayout, applyAutoLayout, swapBoxes, makeRoomFor, swapMobileOrder, setMobileHeight }
}
