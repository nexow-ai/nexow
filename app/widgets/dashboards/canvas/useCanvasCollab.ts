// DashboardCanvas: live collaboration on this screen — the session it belongs to,
// other people's cursors, this pointer streamed out, and the viewer read-only gate.
import { computed, ref, type Ref } from 'vue'
import type { Dashboard } from '~/composables/widgets/useDashboards'
import { useScreenCollab } from '~/composables/collab/useScreenCollab'
import { useCollabScreens } from '~/composables/collab/useCollabScreens'
import { useCollabSession } from '~/composables/collab/useCollabSession'

export interface CanvasCollabDeps {
  dashboard: () => Dashboard
  screenVisible: Ref<boolean>
  reflow: Ref<boolean>
  pointFrac: (clientX: number, clientY: number) => { fx: number; fy: number } | null
}

// Cursors ride the session's private channel, in the SAME 0..1 fraction space
// the canvas already stores widget geometry in — so nothing needs converting and
// a pointer lands beside the same widget on a phone and a 4K monitor.
//
// `enabled: screenVisible` is the cost model, not an optimisation: off-screen
// screens stay MOUNTED in this app, so without it every screen in every
// workspace would be streaming pointers. Presence keeps running either way (your
// avatar stays in the tab, dimmed) — that asymmetry lives in useCollabSession.
export function useCanvasCollab({ dashboard, screenVisible, reflow, pointFrac }: CanvasCollabDeps) {
  const collab = useScreenCollab()
  const collabScreens = useCollabScreens()
  const collabSessionId = computed(() => collab.sessionForScreen(dashboard().id)?.id ?? null)
  // Owner invite dialog — same CollabInviteModal the screen-tab menu opens.
  // Guests never host; their tab menu is Keep copy / Leave instead.
  const collabInviteOpen = ref(false)
  const collabSession = computed(() => collab.sessionForScreen(dashboard().id))
  const isCollabGuest = computed(
    () => !!dashboard().collabId && !dashboard().collabOwned
  )
  // Reflow throws fraction geometry away entirely (the same rule that makes
  // linkLines return [] on a phone), so a cursor drawn from fractions would land
  // on nothing.
  const collabLive = computed(() => screenVisible.value && !reflow.value)
  const collabRoom = useCollabSession(collabSessionId, { enabled: collabLive })
  const collabCursors = computed(() => (collabLive.value ? collabRoom.cursors.value : []))

  function onCollabPointerMove(e: PointerEvent) {
    if (!collabSessionId.value || !collabLive.value) return
    const p = pointFrac(e.clientX, e.clientY)
    if (p) collabRoom.sendCursor(p.fx, p.fy)
  }

  /**
   * Read-only, for either of the two reasons the canvas has.
   *
   * A viewer on a live shared screen is stopped by the SAME mechanism as a locked
   * screen — one behaviour to reason about, one to test, and the drag engine's
   * existing `blocked()` gate gives it for free. What a viewer gets that a locked
   * screen doesn't is a way out: the role chip's "Ask to edit".
   */
  const collabViewer = computed(() =>
    !!dashboard().collabId && !collabScreens.canWrite(dashboard().collabId!)
  )

  return { collabInviteOpen, collabSession, isCollabGuest, collabCursors, onCollabPointerMove, collabViewer }
}
