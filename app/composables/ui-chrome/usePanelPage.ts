// A panel rendered as a page of the app shell rather than as a side panel on the
// canvas. ShellPanelPage provides it; each panel reads it ONCE in setup and lays
// itself out for a page: full width, no resize handle, no maximize, no close, and
// its tabs as a top row or a side list. Everything else — state, stores, actions —
// is the panel's own, which is how a page and its side panel stay one thing.
import type { InjectionKey, Ref } from 'vue'

export interface PanelPage {
  /** True when the panel is a page. */
  page: boolean
  /** Tabs as a list beside the content (PanelTabs reads it). */
  sidenav: boolean
  /** Class for the panel's inner column. */
  columnClass: string
  /** The page's content width in px (0 until measured) — what a body that sizes
   *  its grid on the side panel's width reads instead, as a page. */
  width: Readonly<Ref<number>>
}

const PANEL_PAGE: InjectionKey<PanelPage> = Symbol('nexow-panel-page')
const AS_PANEL: PanelPage = { page: false, sidenav: false, columnClass: '', width: ref(0) }

export function providePanelPage(options: { sidenav: boolean, width: Readonly<Ref<number>> }): void {
  provide(PANEL_PAGE, {
    page: true,
    sidenav: options.sidenav,
    columnClass: options.sidenav ? 'panel-page-column panel-page-column--sidenav' : 'panel-page-column',
    width: options.width
  })
}

export function usePanelPage(): PanelPage {
  return inject(PANEL_PAGE, AS_PANEL)
}
