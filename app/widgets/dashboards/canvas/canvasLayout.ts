// DashboardCanvas: the canvas's layout mode and the size of its scroll content —
// small-screen reflow, scroll axes, zoom and the scroll-content layer's style.
import { computed, type Ref } from 'vue'
import { canvasScrollEnabled, type Dashboard, type Widget } from '~/composables/widgets/useDashboards'
import { computeFlowLayout, contentExtents, shouldReflow, type FlowItem } from '~/utils/dashboard/layout'
import { clampCanvasZoom } from '~/utils/dashboard/zoom'
import { MIN_WIDGET_WIDTHS, type useAppearance } from '~/composables/settings/useAppearance'
import { boardElementHasContent, type BoardElement } from '~/utils/dashboard/boardElement'

// Below this the flow can't keep two columns anyway, and forcing a wider minimum
// would make a lone box overflow its row. Only used when the pref is `off`.
const PHONE_FALLBACK_MIN_W = 240

// How far content must reach past the viewport before it counts as overflow.
// Anything closer is rounding (fractions × size carry float noise, zoom divides
// the viewport into a non-integer length) — see scrollContentStyle.
const SCROLL_SLACK_PX = 1

export interface CanvasLayoutDeps {
  dashboard: () => Dashboard
  /** The canvas's own live viewport size. */
  size: Ref<{ w: number; h: number }>
  topLevelItems: Ref<Widget[]>
  boardElements: Ref<BoardElement[]>
  prefs: ReturnType<typeof useAppearance>['prefs']
  isPhone: Ref<boolean>
}

export function createCanvasLayout({ dashboard, size, topLevelItems, boardElements, prefs, isPhone }: CanvasLayoutDeps) {
  // ---- Small-screen reflow (Appearance → Minimum widget width) ----------------
  // When the canvas is too narrow to keep every box above the configured minimum
  // width, the free canvas gives way to a wrapping flex layout: each box renders
  // from a flow-computed rect (see computeFlowLayout) instead of its fractions.
  const minWidgetWidthPx = computed(() => MIN_WIDGET_WIDTHS[prefs.value.minWidgetWidth] ?? 0)

  // Phones ALWAYS reflow, whatever the width pref says. Screens are overwhelmingly
  // authored on a desktop, and projecting one of those onto a handset as a free
  // canvas produces a grid of unreadable slivers with no way to scroll to the rest.
  // The pref stays in charge of the in-between sizes (a narrowed desktop window, a
  // tablet); on a phone the wrapping stack is the only layout that works, so `off`
  // disables the width-driven reflow, not the device-driven one.
  const flowMinWidth = computed(() => minWidgetWidthPx.value || (isPhone.value ? PHONE_FALLBACK_MIN_W : 0))

  // Reflow on phones, and on narrow viewports where free-canvas boxes would render
  // below the minimum width (the rule itself lives in layout.ts, next to the engine
  // it switches on).
  const reflow = computed(() =>
    shouldReflow({
      canvasW: size.value.w,
      minWidth: minWidgetWidthPx.value,
      isPhone: isPhone.value,
      items: topLevelItems.value
    })
  )

  // Board elements that take a slot in the phone stack: the ones carrying content
  // of their own (a photo, a video, a note). The free canvas is the only layout
  // where a bare shape or a connector arrow means anything — see
  // boardElementHasContent — so decoration keeps sitting reflow out, while media
  // inserted on a phone stays visible ON that phone instead of only on a desktop.
  const stackedBoardElements = computed(() =>
    reflow.value ? boardElements.value.filter(boardElementHasContent) : []
  )

  // The flow layout (rects by id + total content height), recomputed only while
  // reflowing. Boxes read their rect from the context; the height sizes the scroller.
  // Heights and stack order come from the screen's PHONE-ONLY overrides when it has
  // them (mobileFh / mobileOrder) so small-screen edits never touch the desktop
  // geometry the same items render from on a big screen.
  const flow = computed(() => {
    if (!reflow.value) return { rects: new Map(), height: 0 }
    const items: FlowItem[] = [
      ...topLevelItems.value.map((it) => ({
        id: it.id, fx: it.fx, fy: it.fy, fw: it.fw, fh: it.fh, mobileFh: it.mobileFh,
        // A parked widget stays an icon here too — see computeFlowLayout.
        tiled: it.tiled, collapsed: it.collapsed
      })),
      // Annotations have no phone height override of their own; they flow at their
      // canvas proportions, like any box the user hasn't resized on a phone.
      ...stackedBoardElements.value.map((el) => ({ id: el.id, fx: el.fx, fy: el.fy, fw: el.fw, fh: el.fh }))
    ]
    return computeFlowLayout(items, size.value.w, flowMinWidth.value, {
      canvasH: size.value.h,
      order: dashboard().mobileOrder
    })
  })
  const reflowRects = computed(() => flow.value.rects)

  const allowXScroll = computed(() => canvasScrollEnabled(dashboard().allowXScroll))
  const allowYScroll = computed(() => canvasScrollEnabled(dashboard().allowYScroll))

  // Canvas zoom. Forced back to 100% while reflowing: the phone stack is a
  // single column sized to the viewport, so scaling it is either a horizontal
  // scrollbar or a wasted margin — never what "zoom" is being asked for there.
  const zoom = computed(() => (reflow.value ? 1 : clampCanvasZoom(dashboard().zoom)))

  const contentSize = computed(() =>
    // Board elements live in the same fraction space as boxes — a note dragged
    // past the fold has to grow the paper the same way a widget does, or the
    // annotation sits in unscrollable overflow. SharedScreenView already unions
    // both layers; the live canvas has to match.
    contentExtents([...topLevelItems.value, ...boardElements.value], size.value, {
      allowX: allowXScroll.value,
      allowY: allowYScroll.value
    })
  )

  const canvasOverflowClass = computed(() => {
    // Reflowing, the stack is as tall as it needs to be and always scrolls — a
    // screen built on a desktop unrolls into a column that can run many viewports
    // long. `overscroll-contain` keeps that scroll from chaining into the document
    // (pull-to-refresh yanking the whole app away mid-read), and `touch-pan-y`
    // hands vertical panning to the compositor while leaving horizontal gestures
    // for the screen/workspace swipes.
    if (reflow.value) return 'overflow-y-auto overflow-x-hidden overscroll-contain touch-pan-y'
    if (allowXScroll.value && allowYScroll.value) return 'overflow-auto'
    if (allowXScroll.value) return 'overflow-x-auto overflow-y-hidden'
    if (allowYScroll.value) return 'overflow-y-auto overflow-x-hidden'
    return 'overflow-hidden'
  })

  const scrollContentStyle = computed(() => {
    if (reflow.value) return { width: '100%', minWidth: '100%', minHeight: '100%' }
    const cs = contentSize.value
    const z = zoom.value
    const vw = size.value.w
    const vh = size.value.h
    // This layer must never be bigger than the scrollport unless something really
    // sits past the fold, because the canvas measures itself from the scrollport:
    // one stray pixel of overflow brings up a scrollbar, the scrollbar shrinks
    // clientWidth/clientHeight, every box re-derives from the smaller size, the
    // overflow is gone, the scrollbar goes, and the next measure starts it all
    // over — the screen and its widgets vibrating, one relayout per frame. That
    // pixel used to come from `Math.ceil` over float noise ((fx + fw) * w landing
    // at 1000.0000001 → 1001px), from ceil(viewport / zoom) * zoom overshooting
    // the scrollport, and from the boxes' own overhang (edge grips and the link
    // port straddle the border, a box mid-glide is still at its old size).
    //
    // So: covering the screen is a percentage, which resolves against the exact
    // (fractional) scrollport of this out-of-flow layer's containing block — not
    // a rounded clientWidth. A pixel length is used only when the content runs
    // past the viewport by more than the slack, i.e. on a real scroll. And
    // `overflow: clip` keeps descendants' overhang out of the scrollable area:
    // the scroll extent is this layer's box, which the code above decides, never
    // a grip or a tooltip that happens to poke past the last widget. Divided by
    // zoom so scale() still reaches every edge.
    const cover = `${100 / z}%`
    const axis = (enabled: boolean, content: number, viewport: number) => {
      if (!enabled || !viewport) return cover
      return content - viewport / z > SCROLL_SLACK_PX ? `${Math.ceil(content)}px` : cover
    }
    return {
      // Out of flow, so the explicit length is the size — the boxes cannot
      // shrink-wrap this layer back down to themselves.
      position: 'absolute' as const,
      top: '0',
      left: '0',
      width: axis(allowXScroll.value, cs.w, vw),
      height: axis(allowYScroll.value, cs.h, vh),
      minWidth: cover,
      minHeight: cover,
      overflow: 'clip' as const,
      // Left off entirely at 100% rather than written as scale(1): a transform
      // makes this element the containing block for any fixed-position descendant,
      // and the default path should keep behaving exactly as it always has.
      transform: z === 1 ? undefined : `scale(${z})`,
      transformOrigin: '0 0'
    }
  })

  return {
    reflow,
    stackedBoardElements,
    flow,
    reflowRects,
    allowXScroll,
    allowYScroll,
    zoom,
    contentSize,
    canvasOverflowClass,
    scrollContentStyle
  }
}
