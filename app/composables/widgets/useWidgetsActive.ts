import { inject, provide, ref, type InjectionKey, type Ref } from 'vue'

// Whether widgets in the current subtree should mount their heavy iframe runtimes.
//
// app.vue keeps every workspace pane mounted at once (for the vertical slide), and
// each pane keeps every screen mounted (horizontal slide) — so without this gate
// EVERY widget across EVERY screen of EVERY workspace holds a live sandboxed iframe
// (a JS VM + CDN imports + a data subscription) simultaneously. That sets a hard
// memory/CPU ceiling that grows with total widget count (SCALABILITY_FINDINGS #13).
//
// A workspace pane provides this flag (false when it's off-screen); WidgetView reads
// it and renders a lightweight placeholder instead of the runtime when inactive, so
// only the visible workspace's widgets are live. Gating per-WORKSPACE (not per
// screen) keeps it Link-safe: links are created between widgets on the same screen,
// so both endpoints always mount/unmount together with their workspace.
//
// Defaults to `true` when no pane provides it (standalone widgets, unit tests), so
// behaviour is unchanged outside the workspace tree.
const KEY: InjectionKey<Ref<boolean>> = Symbol('nexow:widgetsActive')

export function provideWidgetsActive(active: Ref<boolean>): void {
  provide(KEY, active)
}

export function useWidgetsActive(): Ref<boolean> {
  return inject(KEY, ref(true))
}
