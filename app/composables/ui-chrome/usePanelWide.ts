// A panel's column is "wide" when it has room for more than one column: maximized,
// or a side panel the user dragged wide. One flag, measured on the column itself, for
// every mode — so a panel has one responsive layout (main.css, `.panel-wide`): its
// tabs become a list down the left (`.panel-wide--nav`, UiPanelTabs `vertical`) and
// its body lays out in columns. The panel calls usePanelWide() once and binds `el` to
// its column; what is inside reads the flag with useIsPanelWide().
//
// The same observer reports the width the BODY really has (usePanelBodyWidth), which
// is what a grid sizes its columns on. Without it a maximized panel kept laying out
// for its stored side-panel width — two giant cards across a whole screen.
import type { InjectionKey, Ref } from 'vue'

/** Column width (px) from which the panel lays out in two columns. Under the side
 *  panel's drag cap (MAX_WIDTH 960 in usePanelBehavior), so dragging one out to
 *  its widest always reaches the two-column layout. */
const WIDE_PX = 840

/** Width of the tab list a wide panel stands on its left (`--panel-nav-w`, main.css). */
const NAV_PX = 224

const PANEL_WIDE: InjectionKey<Readonly<Ref<boolean>>> = Symbol('nexow-panel-wide')
const PANEL_BODY_WIDTH: InjectionKey<Readonly<Ref<number>>> = Symbol('nexow-panel-body-width')

export function usePanelWide() {
  const el = ref<HTMLElement | null>(null)
  const wide = ref(false)
  /** The column's own width (0 until measured, or while the panel is closed). */
  const width = ref(0)
  /** What is left for the body once the tab list has taken its column. */
  const bodyWidth = computed(() => (wide.value ? Math.max(0, width.value - NAV_PX) : width.value))
  provide(PANEL_WIDE, wide)
  provide(PANEL_BODY_WIDTH, bodyWidth)
  if (import.meta.client) {
    let observer: ResizeObserver | null = null
    watch(el, (node) => {
      observer?.disconnect()
      if (!node) return
      observer = new ResizeObserver(([entry]) => {
        const next = Math.round(entry?.contentRect.width ?? 0)
        width.value = next
        wide.value = next >= WIDE_PX
      })
      observer.observe(node)
    })
    onBeforeUnmount(() => observer?.disconnect())
  }
  return { el, wide, width, bodyWidth }
}

export function useIsPanelWide(): Readonly<Ref<boolean>> {
  return inject(PANEL_WIDE, ref(false))
}

/** The width (px) the enclosing panel's body has right now — 0 outside a panel, before
 *  the first measure, or while the panel is closed: fall back to the stored width. */
export function usePanelBodyWidth(): Readonly<Ref<number>> {
  return inject(PANEL_BODY_WIDTH, ref(0))
}
