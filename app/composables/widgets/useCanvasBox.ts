// Shared canvas-box scaffolding for WidgetBox and GroupBox (SCALABILITY_BACKLOG #20).
// Both are a free-floating rectangle on the canvas with identical mechanics — pixel
// geometry from fractional storage, ephemeral maximize / fullscreen overlays, and the
// pointer drag/resize engine — that had drifted as two near-identical copies. This wraps all
// of it; each box only supplies its item + how its geometry changes are committed
// (WidgetBox emits to its parent; GroupBox calls the store directly).
//
// Note: the *template* settle signal deliberately stays per-box. WidgetBox listens on
// its root's `@transitionend.self` (its transition list is geometry-only). GroupBox's
// root also transitions box-shadow, so a hover shadow change would fire a spurious
// settle there — it instead forwards a clean geometry-settle from its header. Both
// paths call the single `onSettled` returned here, so the script no longer diverges.
import { computed, onUnmounted, ref, watch } from 'vue'
import type { Ref } from 'vue'
import { useWidgetDrag } from '~/composables/widgets/useWidgetDrag'
import type { WidgetResizeEdge } from '~/composables/widgets/useWidgetDrag'
import type { Widget } from '~/composables/widgets/useDashboards'
import { useCanvasBoxLayer } from '~/composables/widgets/useCanvasBoxLayer'
import { MIN_PX, TILE_PX, availableSpaceRect, flowRefHeight } from '~/utils/dashboard/layout'
import { useCanvasChromeInset } from '~/composables/ui-chrome/useCanvasChromeInset'
import type { CanvasView } from '~/composables/widgets/useCanvasContext'

interface FracGeom {
  fx: number
  fy: number
  fw: number
  fh: number
}

interface PxRect {
  x: number
  y: number
  w: number
  h: number
}

export function useCanvasBox(opts: {
  /** The box's id (widget or group). */
  id: () => string
  /** The box's stored fractional geometry. */
  item: () => FracGeom
  canvasW: () => number
  canvasH: () => number
  /** Canvas-level items for drag collision. */
  siblings: () => Widget[]
  /** Read-only (dashboard or self locked). */
  locked: () => boolean
  /** When true, resizing pushes adjacent widgets (cascade) instead of clamping. */
  pushNeighbors?: () => boolean
  allowXScroll?: () => boolean
  allowYScroll?: () => boolean
  /** True while the canvas is in flex-wrap reflow (positions come from the flow
   *  layout, so the free gestures give way to swap-drag + height resize). */
  reflow?: () => boolean
  /** This box's reflow-computed pixel rect, or null when not reflowing. */
  reflowRect?: () => PxRect | null
  /** Every box's reflow rect — resolves the swap drop target by geometry. */
  reflowRects?: () => Map<string, PxRect>
  /** Client coords → canvas content coords (from the canvas context). */
  toContentPoint?: (clientX: number, clientY: number) => { x: number; y: number } | null
  /** Pan the canvas while a drag rides one of its edges; true when it scrolled. */
  edgeAutoScroll?: (clientX: number, clientY: number) => boolean
  /** Canvas zoom (1 = 100%), for converting client-pixel gesture deltas. */
  zoom?: () => number
  /** The canvas on screen, in content pixels (scroll- and zoom-aware). The overlays
   *  fill it; absent (a box mounted outside a canvas) they fill `canvasW × canvasH`. */
  view?: () => CanvasView | null | undefined
  /** Commit a swap drop (trade places with `targetId`). */
  onSwap?: (targetId: string) => void
  /** Settle the free canvas after a drop that wasn't a swap (make room), biased
   *  toward the axis the drop travelled along. */
  onArrange?: (prefer: 'x' | 'y' | null) => void
  /** Window mode — the drop overlaps and nothing is rearranged. */
  floating?: () => boolean
  /** Drag-onto-the-chrome move (free widgets only — a group owns its members'
   *  layout, so it has nowhere to teleport to). See useWidgetTeleport. */
  teleport?: {
    begin: () => void
    move: (clientX: number, clientY: number) => void
    hovering: () => boolean
    drop: () => boolean
    cancel: () => void
  }
  onUpdate: (patch: Partial<Widget>) => void
  onResize: (size: { w: number; h: number; fromLeft?: boolean; fromTop?: boolean }) => void
  onDragStart: () => void
  onDragEnd: () => void
  onResizeStart: () => void
  onResizeEnd: () => void
  onFocus: () => void
}): {
  px: Ref<PxRect>
  box: Ref<PxRect>
  /** Ephemeral fill of the empty cell around this box, up to neighbouring widgets. */
  maximized: Ref<boolean>
  /** Ephemeral fill of the overlay canvas (live canvas minus bottom chrome). Distinct from maximize. */
  fullscreen: Ref<boolean>
  /** True while either overlay is on (or still settling back). */
  expanded: Ref<boolean>
  raised: Ref<boolean>
  /** True while some other canvas box (widget, group, or join) is raised. */
  othersRaised: Ref<boolean>
  toggleMaximize: () => void
  toggleFullscreen: () => void
  /** Shrink the stored rect to the canvas minimum (exits overlays first). */
  minimize: () => void
  /** True when the stored size is already at (or under) the minimize target. */
  isMinimized: Ref<boolean>
  /** Collapse to an app-icon square, or restore the size it had before. */
  toggleTile: () => void
  toggleCollapse: () => void
  onSettled: () => void
  interacting: Ref<boolean>
  /** True while the box is travelling under the pointer (drag past its first move). */
  dragging: Ref<boolean>
  cursor: Ref<string>
  dragOffset: Ref<{ x: number; y: number } | null>
  start: (e: PointerEvent, mode: 'drag' | 'resize', edge?: WidgetResizeEdge) => void
  /** Abort the active gesture without committing (long-press takeover). */
  cancelGesture: () => void
  /** Keyboard move / resize step (see useWidgetDrag `nudge`). */
  nudge: (mode: 'drag' | 'resize', dx: number, dy: number, edge?: WidgetResizeEdge) => boolean
} {
  // Pixel geometry derived from fractional storage + the live canvas size.
  const px = computed<PxRect>(() => {
    const it = opts.item()
    return {
      x: it.fx * opts.canvasW(),
      y: it.fy * opts.canvasH(),
      w: it.fw * opts.canvasW(),
      h: it.fh * opts.canvasH()
    }
  })

  // Overlays are ephemeral, host-side: the stored fractions stay untouched, so
  // restoring returns the exact original rect. Maximize grows until it touches
  // another box (or the overlay canvas edge). Fullscreen fills the overlay
  // canvas — the live canvas minus the floating bottom chrome (dock / toolbar
  // on the window floor), so a raised box never covers that band.
  const chromeInset = useCanvasChromeInset()
  const maximized = ref(false)
  const fullscreen = ref(false)
  const fullscreenOwner = useState<string | null>('nexow-widget-fullscreen-owner', () => null)
  const panelExpand = usePanelExpand()
  // Opened full screen from its tile: parked back as a tile when full screen ends, so
  // looking at a widget from the panel leaves the user's layout as it was.
  let retileOnExit = false
  watch(fullscreen, on => {
    if (on || !retileOnExit) return
    retileOnExit = false
    void nextTick(() => { if (!(opts.item() as Partial<Widget>).tiled) toggleTile() })
  })
  watch(fullscreenOwner, owner => {
    if (owner !== opts.id()) fullscreen.value = false
    // Asked from outside (the widgets panel's "open" on a card): fill the canvas. A
    // widget parked as a tile renders only its icon, so it is opened back first —
    // full screen over a tile showed a blurred canvas with the icon in the middle.
    else if (!fullscreen.value) {
      const fill = () => { maximized.value = false; raised.value = true; fullscreen.value = true }
      if ((opts.item() as Partial<Widget>).tiled) { toggleTile(); retileOnExit = true; void nextTick(fill) } else fill()
    }
  })
  watch(panelExpand.expandedPanelId, id => { if (id) fullscreen.value = false })
  watch(fullscreen, on => {
    if (on) { panelExpand.collapsePanel(); fullscreenOwner.value = opts.id() }
    else if (fullscreenOwner.value === opts.id()) fullscreenOwner.value = null
  })
  const expanded = computed(() => maximized.value || fullscreen.value)
  // Stays true for the full overlay *and* restore animation, so the box renders
  // above its neighbours until it has settled back into its docked spot.
  const raised = ref(false)
  const layer = useCanvasBoxLayer()
  const othersRaised = computed(() => layer.othersRaised(opts.id()))
  watch(raised, (on) => layer.markRaised(opts.id(), on), { immediate: true })
  watch([maximized, fullscreen], ([max, full]) => layer.markMode(opts.id(), full ? 'fullscreen' : max ? 'maximized' : null), { immediate: true })
  onUnmounted(() => {
    layer.markRaised(opts.id(), false)
    layer.markMode(opts.id(), null)
  })

  function dockedPx(): PxRect {
    if (opts.reflow?.()) {
      const r = opts.reflowRect?.()
      if (r) return r
    }
    return px.value
  }

  function neighborRects(): PxRect[] {
    const selfId = opts.id()
    if (opts.reflow?.()) {
      const out: PxRect[] = []
      for (const [id, r] of opts.reflowRects?.() ?? new Map()) {
        if (id !== selfId) out.push(r)
      }
      return out
    }
    const cw = opts.canvasW()
    const ch = opts.canvasH()
    return opts.siblings()
      .filter((s) => s.id !== selfId)
      .map((s) => ({
        x: s.fx * cw,
        y: s.fy * ch,
        w: s.fw * cw,
        h: s.fh * ch
      }))
  }

  // Canvas the overlays may fill: the part of the canvas ON SCREEN, in content
  // pixels. Content pixels are scaled by the canvas zoom, so at 50% the screen
  // shows twice the unzoomed viewport and at 200% half of it — filling
  // `canvasW × canvasH` from the origin (what this used to do) covered a quarter
  // of a zoomed-out screen and ran off a zoomed-in one, and ignored scroll.
  //
  // The dock and a bottom-docked toolbar float over the live canvas (they are not
  // in its flow), so the reserved band is subtracted here rather than from the
  // stored fractions. It is measured in screen pixels, hence ÷ zoom.
  function overlayFrame(): PxRect {
    const v = opts.view?.()
    const frame = v && v.w > 0 && v.h > 0
      ? { ...v }
      : { x: 0, y: 0, w: opts.canvasW(), h: opts.canvasH() }
    if (!frame.h) return frame
    // Without a view there is no zoomed screen to measure against (a box mounted
    // outside a canvas) — the inset is then already in the frame's own pixels.
    const z = v ? (opts.zoom?.() || 1) : 1
    const inset = Math.min(Math.max(0, chromeInset.bottom.value / z), Math.round(frame.h * 0.4))
    return { ...frame, h: Math.max(0, frame.h - inset) }
  }

  // Maximize grows the box to its neighbours or the frame edge. The space search
  // works on a canvas anchored at 0,0, so it runs in frame-local coordinates.
  function availablePx(): PxRect {
    const f = overlayFrame()
    const local = (r: PxRect): PxRect => ({ x: r.x - f.x, y: r.y - f.y, w: r.w, h: r.h })
    const r = availableSpaceRect(local(dockedPx()), neighborRects().map(local), { w: f.w, h: f.h })
    return { x: r.x + f.x, y: r.y + f.y, w: r.w, h: r.h }
  }

  function canvasPx(): PxRect {
    return overlayFrame()
  }

  function toggleMaximize() {
    if (maximized.value) {
      // Restore: keep `raised` until the shrink animation ends (see onSettled).
      maximized.value = false
    } else {
      fullscreen.value = false
      raised.value = true
      maximized.value = true
    }
  }

  function toggleFullscreen() {
    if (fullscreen.value) {
      fullscreen.value = false
    } else {
      maximized.value = false
      raised.value = true
      fullscreen.value = true
    }
  }

  // Size the user currently sees (overlay, flow rect while reflowing, else stored).
  function visiblePx(wasFullscreen = false, wasMaximized = false): PxRect {
    if (wasFullscreen) return canvasPx()
    if (wasMaximized) return availablePx()
    return dockedPx()
  }

  // Already as small as minimize will go (ignore sub-pixel noise). While
  // reflowing the flow owns the width — every box spans its row — so height is
  // the only axis that can still shrink, and the only one that counts here.
  const isMinimized = computed(() => {
    const v = visiblePx()
    if (opts.reflow?.()) return v.h <= MIN_PX.h + 0.5
    return v.w <= MIN_PX.w + 0.5 && v.h <= MIN_PX.h + 0.5
  })

  // Shrink width AND height from the visible size (half each click, floored at
  // MIN_PX). Writes fractions via onUpdate — header clicks never open a resize
  // gesture, and the cascade path is for edge-drag with neighbour push.
  function minimize() {
    if (opts.locked()) return
    // A tile is already the smallest the box gets, and halving it would fight
    // the fixed square. Guarded here as well as in the menu so a shortcut or a
    // future caller can't resize a tile by accident.
    if ((opts.item() as Partial<Widget>).tiled) return
    const cw = opts.canvasW()
    const ch = opts.canvasH()
    if (!cw || !ch) return

    const wasFullscreen = fullscreen.value
    const wasMaximized = maximized.value
    if (wasFullscreen) fullscreen.value = false
    if (wasMaximized) maximized.value = false

    const current = visiblePx(wasFullscreen, wasMaximized)
    if (opts.reflow?.() ? current.h <= MIN_PX.h + 0.5 : current.w <= MIN_PX.w + 0.5 && current.h <= MIN_PX.h + 0.5) return

    const nextW = Math.max(MIN_PX.w, Math.round(current.w / 2))
    const nextH = Math.max(MIN_PX.h, Math.round(current.h / 2))
    // Reflowing, the flow owns the width and the canvas fractions belong to the
    // desktop, so minimize does what the bottom grip does — shrink the box's
    // phone-side height and nothing else.
    if (opts.reflow?.()) {
      opts.onUpdate({ mobileFh: nextH / flowRefHeight(ch) })
      return
    }
    opts.onUpdate({ fw: nextW / cw, fh: nextH / ch })
  }

  /**
   * Collapse to an app-icon square, or open it back to the size it had.
   *
   * Distinct from `minimize`, which halves the box each click and bottoms out at
   * MIN_PX — still a working widget, just small. A tile is a *state*: the body
   * unmounts, the sandbox stops, and the box becomes a fixed square. So it's
   * persisted (see Widget.tiled), while maximize stays ephemeral.
   *
   * Opening restores the previous rect rather than maximizing or going
   * fullscreen — the whole point is a tidy canvas you can dip into.
   */
  function toggleTile() {
    if (opts.locked()) return
    const cw = opts.canvasW()
    const ch = opts.canvasH()
    if (!cw || !ch) return

    const it = opts.item() as FracGeom & Partial<Widget>

    if (it.tiled) {
      const restore = it.tileRestore
      opts.onUpdate({
        tiled: false,
        tileRestore: undefined,
        // Fall back to a sane rect if the stored one went missing (hand-edited
        // payload, or a widget tiled by an older build).
        fw: restore?.fw ?? Math.max(TILE_PX / cw, 0.22),
        fh: restore?.fh ?? Math.max(TILE_PX / ch, 0.22)
      })
      return
    }

    // Leaving overlays first, so the remembered rect is the docked one rather
    // than the filled or full-canvas one.
    if (maximized.value) maximized.value = false
    if (fullscreen.value) fullscreen.value = false
    raised.value = true

    opts.onUpdate({
      tiled: true,
      tileRestore: { fw: it.fw, fh: it.fh },
      fw: TILE_PX / cw,
      fh: TILE_PX / ch
    })
  }

  function toggleCollapse() {
    if (opts.locked()) return
    let it = opts.item() as FracGeom & Partial<Widget>
    if (it.tiled) { toggleTile(); it = opts.item() as FracGeom & Partial<Widget> }
    maximized.value = false; fullscreen.value = false
    if (it.collapsed) opts.onUpdate({ collapsed: false, fh: it.collapseRestore?.fh ?? 0.3, headerHidden: it.collapseRestore?.headerHidden, collapseRestore: undefined })
    else opts.onUpdate({ collapsed: true, collapseRestore: { fh: it.fh, headerHidden: it.headerHidden }, fh: 34 / (opts.canvasH() || 1), headerHidden: false })
  }

  // Geometry transition finished — drop the elevation once fully restored.
  function onSettled() {
    if (!expanded.value) raised.value = false
  }

  // Where the box actually renders — overlays first, then the flow-layout rect
  // while the canvas is reflowing, else its stored fractional geometry.
  const box = computed<PxRect>(() => {
    if (fullscreen.value) return canvasPx()
    if (maximized.value) return availablePx()
    return dockedPx()
  })

  // Pointer drag/resize (free movement + swap/make-room drops, and the cascade
  // resize, all live in the composable). While reflowing it swaps in the
  // reflow-native gestures instead (swap drag + bottom-edge height resize).
  const { interacting, dragging, cursor, dragOffset, start, cancel, nudge } = useWidgetDrag({
    widgetId: opts.id,
    canvasW: opts.canvasW,
    canvasH: opts.canvasH,
    siblings: opts.siblings,
    blocked: () => opts.locked() || expanded.value,
    reflow: () => !!opts.reflow?.(),
    reflowRect: () => opts.reflowRect?.() ?? null,
    reflowRects: () => opts.reflowRects?.() ?? new Map(),
    toContentPoint: opts.toContentPoint,
    edgeAutoScroll: opts.edgeAutoScroll,
    zoom: opts.zoom,
    onSwap: opts.onSwap,
    onArrange: opts.onArrange,
    floating: opts.floating,
    teleport: opts.teleport,
    allowXScroll: opts.allowXScroll,
    allowYScroll: opts.allowYScroll,
    pushNeighbors: opts.pushNeighbors,
    px: () => px.value,
    onUpdate: opts.onUpdate,
    onResize: opts.onResize,
    onDragStart: opts.onDragStart,
    onDragEnd: opts.onDragEnd,
    onResizeStart: opts.onResizeStart,
    onResizeEnd: opts.onResizeEnd,
    onFocus: opts.onFocus
  })

  // A maximized box keeps its grips. Taking one ends the maximize: the box is
  // docked at exactly the rect it had on screen (so nothing jumps) and the gesture
  // carries on from there as an ordinary resize — it is no longer "maximized",
  // just that size, and Restore has nothing left to undo.
  function releaseMaximize(): void {
    if (!maximized.value || fullscreen.value || opts.locked() || opts.reflow?.()) return
    const cw = opts.canvasW()
    const ch = opts.canvasH()
    if (!cw || !ch) return
    const r = availablePx()
    opts.onUpdate({ fx: r.x / cw, fy: r.y / ch, fw: r.w / cw, fh: r.h / ch })
    maximized.value = false
  }

  function startGesture(e: PointerEvent, mode: 'drag' | 'resize', edge?: WidgetResizeEdge): void {
    if (mode === 'resize') releaseMaximize()
    start(e, mode, edge)
  }

  function nudgeGesture(mode: 'drag' | 'resize', dx: number, dy: number, edge?: WidgetResizeEdge): boolean {
    if (mode === 'resize') releaseMaximize()
    return nudge(mode, dx, dy, edge)
  }

  return {
    px,
    box,
    maximized,
    fullscreen,
    expanded,
    raised,
    othersRaised,
    toggleMaximize,
    toggleFullscreen,
    minimize,
    isMinimized,
    toggleTile,
    toggleCollapse,
    onSettled,
    interacting,
    dragging,
    cursor,
    dragOffset,
    start: startGesture,
    cancelGesture: cancel,
    nudge: nudgeGesture
  }
}
