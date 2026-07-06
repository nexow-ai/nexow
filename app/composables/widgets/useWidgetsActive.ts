import { inject, provide, ref, type InjectionKey, type Ref } from 'vue'

// Whether widgets in the current subtree should mount their heavy iframe runtimes.
//
// app.vue keeps every workspace pane mounted at once (for the vertical slide), and
// each pane keeps every screen mounted (horizontal slide) — so without this gate
// EVERY widget across EVERY screen of EVERY workspace holds a live sandboxed iframe
// (a JS VM + CDN imports + a data subscription) simultaneously. That sets a hard
// memory/CPU ceiling that grows with total widget count (SCALABILITY_FINDINGS #13).
//
// The flag is provided at TWO levels and narrows as it descends: the workspace pane
// provides it (false when the pane is off-screen), then each DashboardCanvas re-
// provides it ANDed with "am I the active screen" — so WidgetView ends up live only
// on the visible screen of the visible workspace and renders a lightweight
// placeholder everywhere else. Both endpoints of a link live on the same screen, so
// they always mount/unmount together (Link-safe) at either granularity.
//
// Defaults to `true` when nobody provides it (standalone widgets, unit tests), so
// behaviour is unchanged outside the workspace tree.
const KEY: InjectionKey<Ref<boolean>> = Symbol('nexow:widgetsActive')

export function provideWidgetsActive(active: Ref<boolean>): void {
  provide(KEY, active)
}

export function useWidgetsActive(): Ref<boolean> {
  return inject(KEY, ref(true))
}
