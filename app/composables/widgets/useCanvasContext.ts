// Canvas geometry context for the box subtree (SCALABILITY_BACKLOG #21).
//
// DashboardCanvas used to prop-drill canvas-w / canvas-h and the whole siblings
// (topLevelItems) array into every WidgetBox/GroupBox — and siblings drilled further
// down into WidgetView. Both the live canvas size and the canvas-level item set are
// single shared values, so they belong in a provide/inject context the boxes read
// directly. This changes no runtime behaviour; it just removes the drill.
import { inject, provide, ref, type InjectionKey, type Ref } from 'vue'
import type { Widget } from '~/composables/widgets/useDashboards'
import type { Rect } from '~/utils/dashboard/layout'
import type { BoardElement } from '~/utils/dashboard/boardElement'
import type { ConnectorPorts, FracBox } from '~/utils/dashboard/connectorPath'

/** The part of the canvas on screen, in canvas CONTENT pixels (the unzoomed space
 *  fractions × `size` live in). At 100% it is the viewport at the scroll offset;
 *  at zoom z it is the viewport divided by z — twice as much canvas at 50%. */
export interface CanvasView {
  x: number
  y: number
  w: number
  h: number
}

export interface CanvasContext {
  startGroupDrag?: (event: PointerEvent, id: string) => boolean
  /** Captured multi-drag cohort; each member paints with direct pointer tracking. */
  groupDragIds?: Ref<readonly string[]>
  /** Live viewport pixel size; fractions are always relative to this. */
  size: Ref<{ w: number; h: number }>
  /** Scrollable content layer size (≥ viewport on enabled axes). */
  contentSize: Ref<{ w: number; h: number }>
  /** Per-screen scroll toggles — forwarded to drag/resize clamping. */
  allowXScroll: Ref<boolean>
  allowYScroll: Ref<boolean>
  /** Canvas-level items (free widgets + groups) for drag collision + link eligibility. */
  topLevelItems: Ref<Widget[]>
  /** True when the canvas is too narrow to keep widgets above the minimum width,
   *  so boxes render from the flex-wrap reflow layout instead of their fractions. */
  reflow: Ref<boolean>
  /** Reflow pixel rect per box id (only populated while `reflow` is true). */
  reflowRects: Ref<Map<string, Rect>>
  /** Canvas zoom (1 = 100%). Purely visual — fractions and `size` are unzoomed,
   *  so only client-pixel measurements have to divide by it. */
  zoom: Ref<number>
  /** What the user is looking at, in content pixels (scroll- AND zoom-aware). The
   *  overlays (fullscreen / maximize) fill THIS, so they meet the four corners of
   *  the screen at any zoom. Scroll lands once it settles, not per frame. */
  view: Ref<CanvasView>
  /** Client coords → canvas content coords (scroll- AND zoom-aware); null when
   *  unmeasured. Drives every drag: the box position, the swap-drag ghost and
   *  the drop-target hit test. */
  toContentPoint: (clientX: number, clientY: number) => { x: number; y: number } | null
  /** Pan the canvas while a drag rides one of its edges. Returns true when it
   *  actually scrolled — the drag keeps a rAF loop alive on that answer. */
  edgeAutoScroll: (clientX: number, clientY: number) => boolean
  /** The screen's board elements (frames move what sits inside them). */
  boardElements?: Ref<BoardElement[]>
  /** Every box a connector can attach to — board elements, free widgets and groups —
   *  by id, in fractions. Bound arrows are routed against this. */
  boardBoxes?: Ref<ReadonlyMap<string, FracBox>>
  /** Where along their sides connector ends attach when several share one, by connector id. */
  boardPorts?: Ref<ReadonlyMap<string, ConnectorPorts>>
  /** The selected board elements; a drag of one of them carries all of them. */
  boardSelection?: Ref<string[]>
  /** Select a board element (a connector drawn from an anchor selects itself). */
  selectBoard?: (id: string, mode?: 'replace' | 'toggle' | 'keep') => void
  /** Snap guides while a board element is dragged, in fractions (one line per axis). */
  boardGuides?: Ref<{ x?: number; y?: number } | null>
}

// Exported so a box mounted standalone in a test can provide its own context.
export const CANVAS_CONTEXT_KEY: InjectionKey<CanvasContext> = Symbol('nexow:canvasContext')

/** Provide the canvas geometry context to the box subtree (from DashboardCanvas). */
export function provideCanvasContext(ctx: CanvasContext): void {
  provide(CANVAS_CONTEXT_KEY, ctx)
}

/** Read the canvas context. Falls back to an empty canvas when unprovided (e.g. a box
 *  mounted outside a DashboardCanvas). */
export function useCanvasContext(): CanvasContext {
  return inject(
    CANVAS_CONTEXT_KEY,
    () => ({
      size: ref({ w: 0, h: 0 }),
      contentSize: ref({ w: 0, h: 0 }),
      allowXScroll: ref(false),
      allowYScroll: ref(false),
      topLevelItems: ref([]),
      reflow: ref(false),
      reflowRects: ref(new Map()),
      zoom: ref(1),
      view: ref({ x: 0, y: 0, w: 0, h: 0 }),
      toContentPoint: () => null,
      edgeAutoScroll: () => false
    }),
    true
  )
}
