import { inject, provide, ref, type InjectionKey, type Ref } from 'vue'
import { whenIdle } from '~/utils/idle'

// ---- boot warm-up ------------------------------------------------------------
//
// The MOUNT gate below bounds live iframes to the VISIBLE WORKSPACE — but that
// workspace keeps every one of its screens mounted, so a cold boot builds a
// sandboxed runtime for every widget on every screen in the same tick as the one
// screen the user is actually looking at. Each runtime is a document, a JS VM and
// whatever the generated code imports, all on the shared main thread: with a few
// screens' worth of widgets, the screen you booted onto is the LAST thing to become
// interactive, gated on N others nobody can see.
//
// So the first pass mounts the visible screen only, and the rest follow on the
// browser's first idle slice. This is purely a boot ordering change — once warmed
// up, every screen of the visible workspace is mounted exactly as before, so
// horizontal screen switches stay instant and stateful. Switching to a cold screen
// during the warm-up window mounts it immediately anyway (the screen-active half of
// the gate doesn't wait on this).
//
// Screens are released ONE PER IDLE SLICE rather than all at once, so the burst the
// boot used to take up front doesn't simply land a second later as one long task. The
// widgets released this way then queue individually behind ~/widgets/mountQueue, so a
// warmed screen builds its sandboxes a couple at a time rather than in one block.
// Each release has a hard deadline as well as an idle trigger: a hidden tab may
// never go idle in the way requestIdleCallback wants, and a screen that never mounts
// is worse than one that mounts during a busy frame.
// 600ms, not 2s: on a busy boot the deadline is what paces the queue, and at two
// seconds a workspace of eight live screens took sixteen seconds to warm — long
// enough for the user to reach a screen before its runtimes existed.
const WARMUP_DEADLINE_MS = 600

const _pending: (() => void)[] = []
let _draining = false
/** Bumped on reset so a drain scheduled before a test teardown cannot steal
 *  the next case's queue after `__resetWidgetMountWarmup`. */
let _epoch = 0

function drain(): void {
  if (_draining) return
  _draining = true
  const epoch = _epoch
  const step = () => {
    if (epoch !== _epoch) return
    const next = _pending.shift()
    if (!next) {
      _draining = false
      return
    }
    next()
    whenIdle(step, WARMUP_DEADLINE_MS)
  }
  whenIdle(step, WARMUP_DEADLINE_MS)
}

/**
 * May the screen you are NOT looking at mount its runtimes yet?
 *
 * One ref per caller, flipped when this screen's turn in the warm-up queue comes
 * up. Callers that need to mount sooner (their screen became the visible one) just
 * ignore it — see the `props.active ||` half of the gate in DashboardCanvas.
 *
 * Only canvases in the VISIBLE workspace join the queue. Off-workspace panes
 * cannot mount widgets (the pane's MOUNT gate is false) and enqueuing them
 * only delays the off-screen screens of the workspace the user is actually on.
 * Those callers are marked warm immediately; the workspace flag still keeps
 * their runtimes unmounted until the pane is shown.
 *
 * `inVisibleWorkspace` defaults to the injected MOUNT gate. Pass it explicitly
 * when the caller already has the pane flag (DashboardCanvas) or in tests.
 */
export function useWidgetMountWarmup(inVisibleWorkspace?: boolean): Ref<boolean> {
  const warm = ref(!import.meta.client)
  if (import.meta.client) {
    const eligible = inVisibleWorkspace ?? useWidgetsActive().value
    if (eligible) {
      _pending.push(() => (warm.value = true))
      drain()
    } else {
      warm.value = true
    }
  }
  return warm
}

/** Test hook: empty the warm-up queue between cases. */
export function __resetWidgetMountWarmup(): void {
  _pending.length = 0
  _draining = false
  _epoch++
}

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
// so behaviour is unchanged outside the workspace tree.
//
// WIRES read these gates rather than being bounded by them. A wire may join any two
// widgets in the account (useLinkableWidgets), and the DATA gate does not affect it —
// an off-screen widget of the visible workspace is still mounted, so a wire delivers
// into it and it is up to date the moment you slide to it. The MOUNT gate does: a
// widget in another WORKSPACE has no iframe, so nothing can be delivered to it until
// that workspace is shown, which is why the wire picker labels that group.

//  • LIVE SET (`useScreenLiveSet`) — which of the visible workspace's OFF-SCREEN
//    screens may keep their runtimes. The pane keeps every screen's SLOT on the
//    track, but only the screens inside ~/widgets/screenBudget (recently shown, or
//    next to the one on display) hold live iframes — and only those render their
//    boxes at all (WorkspacePane `rendered`); the rest are an empty strip until they
//    are slid to, then mount their boxes and boot their widgets through the mount
//    queue behind their last stills. This is the one deliberate hole in "freeze,
//    don't tear down": a screen outside the budget is torn down, because on a
//    production build a workspace of a dozen screens ran 70+ sandboxes at idle,
//    dropped frames doing nothing, and spent four to six seconds of every boot
//    building boxes for canvases nobody was looking at. The screen on display is
//    always in the set.

const ACTIVE_KEY: InjectionKey<Ref<boolean>> = Symbol('nexow:widgetsActive')
const VISIBLE_KEY: InjectionKey<Ref<boolean>> = Symbol('nexow:widgetVisible')
const LIVE_SET_KEY: InjectionKey<Ref<ReadonlySet<string>>> = Symbol('nexow:screenLiveSet')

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

/** Provide the set of screen ids (of one workspace pane) allowed to keep live runtimes
 *  while off-screen. See ~/widgets/screenBudget. */
export function provideScreenLiveSet(live: Ref<ReadonlySet<string>>): void {
  provide(LIVE_SET_KEY, live)
}

/** Read the live set. `null` when unprovided (standalone canvases, unit tests): every
 *  screen may stay live. */
export function useScreenLiveSet(): Ref<ReadonlySet<string>> | null {
  return inject(LIVE_SET_KEY, null)
}
