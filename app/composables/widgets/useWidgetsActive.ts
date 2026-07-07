import { inject, provide, ref, type InjectionKey, type Ref } from 'vue'

// Two liveness flags flow down the workspace → screen → widget tree, each gating a
// different cost (SCALABILITY_FINDINGS #13):
//
//  • MOUNT gate (`useWidgetsActive`) — whether a widget should mount its heavy
//    sandboxed iframe at all. app.vue keeps every workspace pane mounted (vertical
//    slide) and each pane keeps every screen mounted (horizontal slide), so without
//    a gate EVERY widget everywhere holds a live iframe (a JS VM + CDN imports)
//    simultaneously. The workspace pane provides `false` when it's off-screen;
//    WidgetView then renders a lightweight placeholder instead of the runtime. This
//    bounds live iframes to the visible workspace. Off-WORKSPACE widgets unmount
//    (workspace switches are infrequent, so the reload on return is acceptable).
//
//  • DATA gate (`useWidgetVisible`) — whether a MOUNTED widget should actually poll
//    its data. Within the visible workspace, the off-screen screens stay mounted
//    (so horizontal screen switches are instant, no reload) but each DashboardCanvas
//    provides `false` when it isn't the active screen, and WidgetRuntime pauses that
//    widget's live subscriptions (dropping its share of the upstream WS/poll load)
//    until its screen is shown again. So off-screen widgets keep their DOM + state
//    but stop making calls — the "freeze, don't tear down" model.
//
// Both default to `true` when nobody provides them (standalone widgets, unit tests),
// so behaviour is unchanged outside the workspace tree. Links are always intra-
// screen, so both endpoints share a screen and gate together at either granularity.

const ACTIVE_KEY: InjectionKey<Ref<boolean>> = Symbol('nexow:widgetsActive')
const VISIBLE_KEY: InjectionKey<Ref<boolean>> = Symbol('nexow:widgetVisible')

/** Provide the MOUNT gate for a subtree (the workspace pane: is this the visible
 *  workspace). */
export function provideWidgetsActive(active: Ref<boolean>): void {
  provide(ACTIVE_KEY, active)
}

/** Read the MOUNT gate. `true` when unprovided. */
export function useWidgetsActive(): Ref<boolean> {
  return inject(ACTIVE_KEY, ref(true))
}

/** Provide the DATA gate for a subtree (the screen canvas: is this the visible
 *  screen of the visible workspace). */
export function provideWidgetVisible(visible: Ref<boolean>): void {
  provide(VISIBLE_KEY, visible)
}

/** Read the DATA gate. `true` when unprovided. */
export function useWidgetVisible(): Ref<boolean> {
  return inject(VISIBLE_KEY, ref(true))
}
