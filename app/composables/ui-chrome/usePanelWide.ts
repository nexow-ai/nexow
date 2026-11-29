// A panel's column is "wide" when it has room for two columns side by side: as a
// page on a big screen, maximized, or a side panel the user dragged wide. One flag,
// measured on the column itself, for every mode — so a panel and its page are one
// component with one responsive layout (main.css, `.panel-wide`). The panel calls
// usePanelWide() once and binds `el` to its column; what is inside reads the flag
// with useIsPanelWide().
import type { InjectionKey, Ref } from 'vue'

/** Column width (px) from which the panel lays out in two columns. Under the side
 *  panel's drag cap (MAX_WIDTH 960 in usePanelBehavior), so dragging one out to
 *  its widest always reaches the two-column layout. */
const WIDE_PX = 840

const PANEL_WIDE: InjectionKey<Readonly<Ref<boolean>>> = Symbol('nexow-panel-wide')

export function usePanelWide() {
  const el = ref<HTMLElement | null>(null)
  const wide = ref(false)
  provide(PANEL_WIDE, wide)
  if (import.meta.client) {
    let observer: ResizeObserver | null = null
    watch(el, (node) => {
      observer?.disconnect()
      if (!node) return
      observer = new ResizeObserver(([entry]) => {
        wide.value = (entry?.contentRect.width ?? 0) >= WIDE_PX
      })
      observer.observe(node)
    })
    onBeforeUnmount(() => observer?.disconnect())
  }
  return { el, wide }
}

export function useIsPanelWide(): Readonly<Ref<boolean>> {
  return inject(PANEL_WIDE, ref(false))
}
