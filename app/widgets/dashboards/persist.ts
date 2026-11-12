// The WRITE side of the workspace blob: the once-per-app watchers that persist the
// tree (debounced localStorage + cloud push + live-session push) and the per-window
// view, plus the gesture-safe adoption of cross-tab / remote / live-session blobs.
// The useDashboards facade calls the two bind* functions; the read side (load,
// normalize, the storage keys) is schema.ts.
import { effectScope, watch, type Ref } from 'vue'
import { safeLocalSet } from '~/utils/persistence/safeStorage'
import { registerWorkspacesAdopter } from '~/sync/replicator'
import { queueCollabPush, type CollabScreenNode } from '~/sync/collabLayoutSync'
import { registerCollabAdopter } from '~/sync/collabAdopt'
import { isLayoutSyncActive, queueLayoutPush } from '~/sync/layoutSync'
import { notifyLocalChange } from '~/utils/persistence/crossTab'
import { realtimeSyncEnabled } from '~/sync/realtimePref'
import { WINDOW_VIEW_KEY } from '~/utils/persistence/windowScope'
import { onGestureSettled } from '~/composables/widgets/useUndoHistory'
import {
  LAST_ACTIVE_SCREEN_KEY,
  LAST_ACTIVE_WORKSPACE_KEY,
  normalize,
  STORAGE_KEY,
  type PersistedState,
  type WindowView
} from '~/widgets/dashboards/schema'
import { COLLAB_WORKSPACE_ID, type Dashboard, type Workspace } from '~/widgets/dashboards/types'

// Ensures the localStorage persistence watcher is registered only once,
// no matter how many components call useDashboards().
let persistenceBound = false
// Same, for the per-window view (sessionStorage) watcher.
let viewPersistBound = false
// Trailing-debounce timer for the persist write: a drag/resize mutates the whole
// workspace tree every frame, and re-serializing + writing localStorage on each
// one was the main source of drag jank. Collapse a burst into one write.
let _persistTimer: ReturnType<typeof setTimeout> | null = null

/** Cancel a pending debounced persist so a storage swap isn't overwritten. */
export function cancelWorkspacesPersist(): void {
  if (_persistTimer) {
    clearTimeout(_persistTimer)
    _persistTimer = null
  }
}

/**
 * The synced/persisted projection of the workspace tree: CONTENT only. The active
 * workspace + per-workspace active screen are per-window view state (see WindowView) and
 * are deliberately stripped here so they neither ride the cloud-sync bundle nor drag a
 * sibling tab to the same screen via the cross-tab `storage` adoption below.
 */
function contentBlob(state: PersistedState): { schemaVersion?: number; workspaces: Omit<Workspace, 'activeDashboardId'>[] } {
  return {
    schemaVersion: state.schemaVersion,
    workspaces: state.workspaces
      // Screens shared WITH us live in a synthetic workspace that is not ours to
      // keep. Dropping it here is why leaving every session leaves no empty
      // workspace behind.
      .filter((ws) => ws.id !== COLLAB_WORKSPACE_ID)
      .map(({ activeDashboardId: _drop, ...ws }) => ({
      ...ws,
      dashboards: ws.dashboards
        // A screen someone else shared with us is EPHEMERAL. Keeping it out of
        // the durable tree is what guarantees leaving a session leaves no
        // phantom screen behind, and that a guest's own layout row never
        // contains a foreign screen id. Structural, not procedural.
        .filter((d) => !d.collabId || d.collabOwned)
        // The OWNER keeps a POINTER: enough to re-bind the screen after a reload
        // and on their other devices, with no geometry at all. Shipping the
        // widgets here too would create a second authority for the same screen
        // and a CAS race between two tables.
        .map((d) => (d.collabId
          ? { id: d.id, name: d.name, icon: d.icon, collabId: d.collabId, collabOwned: true, widgets: [] }
          : d))
    }))
  }
}

/** The node a live session's row carries: the screen minus the local-only tags
 *  that say which session it belongs to, and minus the zoom — a live session
 *  shares the LAYOUT, not how close each person is sitting to it. */
function collabNodeOf(d: Dashboard) {
  const { collabId: _id, collabOwned: _owned, zoom: _zoom, ...node } = d
  return node
}

/**
 * Re-apply the geometry a local gesture changed (relative to its base snapshot) on top
 * of an adopted remote blob, so the peer's concurrent edit and the user's drag BOTH
 * survive the replay of a gesture-deferred adoption. Only frames can change during a
 * gesture — the canvas rect (fx/fy/fw/fh), plus the phone-layout height and stack
 * order, which are what the small-screen gestures write instead — so that is all the
 * overlay carries; an id missing from the remote blob (the peer deleted it mid-drag)
 * is simply not restored — a delete beats a move. Mutates and returns `remote`.
 */
function overlayGestureFrames(
  remote: PersistedState,
  local: PersistedState,
  baseSnap: string | null
): PersistedState {
  if (!baseSnap) return remote
  let base: PersistedState
  try {
    base = JSON.parse(baseSnap) as PersistedState
  } catch {
    return remote
  }
  type Frame = { fx: number; fy: number; fw: number; fh: number; mobileFh?: number }
  const sameFrame = (a: Frame, b: Frame) =>
    a.fx === b.fx && a.fy === b.fy && a.fw === b.fw && a.fh === b.fh && a.mobileFh === b.mobileFh
  const frames = (s: PersistedState) => {
    const m = new Map<string, Frame>()
    for (const ws of s.workspaces ?? []) {
      for (const d of ws.dashboards ?? []) {
        for (const w of d.widgets) m.set(`w:${w.id}`, { fx: w.fx, fy: w.fy, fw: w.fw, fh: w.fh, mobileFh: w.mobileFh })
        for (const g of d.groups ?? []) m.set(`g:${g.id}`, { fx: g.fx, fy: g.fy, fw: g.fw, fh: g.fh, mobileFh: g.mobileFh })
      }
    }
    return m
  }
  // Phone stack order is per-screen, not per-box, so it rides along separately.
  const orders = (s: PersistedState) => {
    const m = new Map<string, string | undefined>()
    for (const ws of s.workspaces ?? []) {
      for (const d of ws.dashboards ?? []) m.set(d.id, d.mobileOrder ? d.mobileOrder.join('|') : undefined)
    }
    return m
  }
  const before = frames(base)
  const moved = new Map<string, Frame>()
  for (const [id, now] of frames(local)) {
    const was = before.get(id)
    if (was && !sameFrame(was, now)) moved.set(id, now)
  }
  const orderBefore = orders(base)
  const reordered = new Set<string>()
  for (const [id, now] of orders(local)) {
    if (orderBefore.has(id) && orderBefore.get(id) !== now) reordered.add(id)
  }
  if (!moved.size && !reordered.size) return remote
  const localOrder = new Map<string, string[] | undefined>()
  for (const ws of local.workspaces ?? []) {
    for (const d of ws.dashboards ?? []) localOrder.set(d.id, d.mobileOrder)
  }
  for (const ws of remote.workspaces ?? []) {
    for (const d of ws.dashboards ?? []) {
      if (reordered.has(d.id)) d.mobileOrder = localOrder.get(d.id)
      for (const w of d.widgets) {
        const f = moved.get(`w:${w.id}`)
        if (f) Object.assign(w, f)
      }
      for (const g of d.groups ?? []) {
        const f = moved.get(`g:${g.id}`)
        if (f) Object.assign(g, f)
      }
    }
  }
  return remote
}

/** Persist the per-window view (sessionStorage + the device-durable "last used"
 *  pointers), registered a single time per app. */
export function bindWindowViewPersistence(view: Ref<WindowView>): void {
  if (import.meta.client && !viewPersistBound) {
    viewPersistBound = true
    // DETACHED effect scope: these once-per-app watchers are registered from
    // whichever component calls useDashboards() first, and a plain watch()
    // would die with that component's scope on unmount (navigating to a public
    // page silently killed persistence, and stale state later clobbered the
    // live workspace). A detached scope outlives every component.
    effectScope(true).run(() => {
      watch(
        view,
        (v) => {
          try { sessionStorage.setItem(WINDOW_VIEW_KEY, JSON.stringify(v)) } catch { /* storage unavailable */ }
          // Mirror the device-durable "last used" pointers too (see loadWindowView)
          // so the NEXT window/tab/PWA relaunch on this device resumes here.
          try {
            if (v.activeWorkspaceId) localStorage.setItem(LAST_ACTIVE_WORKSPACE_KEY, v.activeWorkspaceId)
            localStorage.setItem(LAST_ACTIVE_SCREEN_KEY, JSON.stringify(v.activeScreen))
          } catch { /* storage unavailable */ }
        },
        { deep: true }
      )
    })
  }
}

/** What the workspace persistence needs from the facade: the persisted tree and the
 *  gesture/undo hooks of useUndoHistory. */
export interface WorkspacePersistenceDeps {
  persisted: Ref<PersistedState>
  isGesturing: () => boolean
  endGesture: () => void
  resetUndo: () => void
}

export function bindWorkspacePersistence(deps: WorkspacePersistenceDeps): void {
  const { persisted, isGesturing, endGesture, resetUndo } = deps

  // Persist on any change (client only), registered a single time. Debounced
  // (200ms trailing) so a drag/resize burst collapses into one write instead of
  // re-serializing the whole workspace tree every frame. A pending write is
  // flushed on tab hide/close so nothing in the debounce window is lost.
  if (import.meta.client && !persistenceBound) {
    persistenceBound = true
    const flushPersist = () => {
      if (_persistTimer) {
        clearTimeout(_persistTimer)
        _persistTimer = null
      }
      // Persist CONTENT only — the active workspace/screen pointers are per-window
      // (sessionStorage), so they must not reach localStorage (shared + synced).
      const blob = contentBlob(persisted.value)
      // The device write ALWAYS happens, gesture or not: it is synchronous, local and
      // free, and it is what a crash/kill mid-drag recovers from. (Holding it too — an
      // earlier version of this guard did — meant a gesture that never delivered its
      // `dragend` silently stopped saving the canvas entirely.)
      safeLocalSet(STORAGE_KEY, JSON.stringify(blob))
      // Signed-in cloud mode: the DIRECT push to the workspace_layouts row is the
      // durable write (localStorage above is only the warm-boot cache). No-op when
      // the sync isn't started (privacy mode / signed out).
      //
      // Held mid-gesture, and only mid-gesture: the tree is in transit frame-by-frame,
      // so pushing would (a) burn a rev bump + account-wide realtime fan-out per
      // debounce window of a multi-second drag, and (b) — when a remote adoption is
      // parked behind this very gesture — overwrite the peer's NEWER row with a tree
      // that never saw it, under a rev layoutSync has already advanced past. The
      // gesture-settled hook below re-arms the flush, so the final state always lands.
      if (!isGesturing()) queueLayoutPush(blob)
      // SECOND SINK: each live shared screen pushes its own CAS'd node to
      // screen_collab_layout, because the blob above deliberately carries only a
      // pointer for it. Same `!isGesturing()` gate, for the same two reasons — a
      // multi-second drag must not burn a rev + fan-out per debounce window, and
      // must not overwrite a peer's newer row with a tree that never saw it. The
      // gesture-settled hook re-arms this flush, so the final state always lands.
      if (!isGesturing()) {
        for (const ws of persisted.value.workspaces) {
          for (const d of ws.dashboards) {
            if (d.collabId) queueCollabPush(d.collabId, collabNodeOf(d))
          }
        }
      }
      // Other tabs adopt this via the `storage` event below; also nudge the realtime
      // cloud-push scheduler in this tab (layout doesn't ride the cross-tab channel).
      notifyLocalChange()
    }
    // DETACHED scope — same reason as the view watcher above: this is THE
    // writer for both localStorage and the cloud push scheduler; it must
    // survive the unmount of whichever component happened to register it.
    effectScope(true).run(() => {
      watch(
        persisted,
        () => {
          if (_persistTimer) clearTimeout(_persistTimer)
          _persistTimer = setTimeout(flushPersist, 200)
        },
        { deep: true }
      )
    })
    // Leaving (tab close, backgrounding) SETTLES a live gesture first, then persists.
    // Without the settle, flushPersist would hold the cloud push exactly when it is the
    // last chance to make it — a drag interrupted by closing the tab would live on in
    // localStorage and never reach the account. Settling also lands any adoption parked
    // behind that gesture, so what gets pushed is the merged tree, not a pre-merge one.
    const flushOnExit = () => {
      if (isGesturing()) endGesture()
      flushPersist()
    }
    window.addEventListener('beforeunload', flushOnExit)
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushOnExit()
    })

    // ---- Remote / cross-tab adoption, gesture-safe. ----
    //
    // A blob can arrive while a drag/resize is in flight. Adopting on the spot would
    // yank the widget out from under the pointer — but DROPPING it (the old behavior)
    // was silent data destruction: layoutSync records the remote rev as seen before
    // the adopter runs, so the next local push would beat the CAS with a tree that
    // never contained the peer's change and erase it account-wide. Park the NEWEST
    // incoming blob instead and replay it when the gesture settles, overlaying the
    // frames the gesture itself moved so neither side loses.
    //
    // Compare CONTENT only: a difference in the (inert) active pointers must not force
    // a needless adopt + undo reset. Adopting incoming content leaves this window's
    // `view` untouched, so a peer's edits arrive without yanking this window to
    // another screen; the active-pointer getters re-validate against the new list.
    let pendingAdoption: PersistedState | null = null
    // Peer edits to a shared screen that landed mid-gesture, keyed by session.
    // Parked rather than applied, then replayed with this gesture's own frames
    // overlaid — see the settle hook below.
    const pendingCollabAdoption = new Map<string, Dashboard>()

    const adoptBlob = (incoming: PersistedState) => {
      if (JSON.stringify(contentBlob(incoming)) === JSON.stringify(contentBlob(persisted.value))) return
      persisted.value = incoming
      resetUndo()
    }
    const adoptOrDefer = (incoming: PersistedState) => {
      if (isGesturing()) {
        pendingAdoption = incoming
        return
      }
      pendingAdoption = null
      adoptBlob(incoming)
    }

    onGestureSettled((baseSnap) => {
      const parked = pendingAdoption
      pendingAdoption = null
      if (parked) {
        adoptBlob(overlayGestureFrames(parked, persisted.value, baseSnap))
      }
      // Peer edits to a shared screen that arrived mid-drag. Replayed through the
      // same overlay so the peer's change and this user's drag both survive: wrap
      // the one screen into a one-workspace tree, overlay the frames this gesture
      // actually moved, unwrap. An id the peer deleted is simply not restored —
      // a delete beats a move, which is overlayGestureFrames' own rule.
      for (const [sessionId, node] of pendingCollabAdoption) {
        const target = findByCollabId(sessionId)
        if (!target) continue
        const wrapped = { workspaces: [{ id: 'x', name: 'x', activeDashboardId: node.id, dashboards: [node] }] } as PersistedState
        const merged = overlayGestureFrames(wrapped, persisted.value, baseSnap)
        const screen = merged.workspaces[0]?.dashboards[0]
        if (screen) spliceDashboard(target.id, screen)
      }
      pendingCollabAdoption.clear()
      // The persist debounce may have fired (and been refused) while the gesture was
      // held — re-arm it so the settled state always reaches disk and the cloud.
      if (_persistTimer) clearTimeout(_persistTimer)
      _persistTimer = setTimeout(flushPersist, 200)
    })

    // Cross-tab: another tab wrote the workspaces blob. Without this, two tabs hold
    // divergent in-memory copies and the last one to persist silently discards the
    // other's screens/widgets. We adopt the incoming blob (last-writer-wins, the
    // same model the localStorage persistence already uses) so this tab converges
    // instead of diverging. The adopted state invalidates the local undo history.
    window.addEventListener('storage', (e) => {
      if (e.key !== STORAGE_KEY || e.newValue == null) return
      // Live cross-tab layout adoption is a Realtime-sync feature; skip while it's off
      // (the tab still keeps its own edits, just doesn't auto-adopt another tab's).
      if (!realtimeSyncEnabled()) return
      // Signed-in cloud mode: sibling tabs converge through the workspace_layouts
      // realtime channel, whose rows carry a rev (stale ones are dropped). This raw
      // storage event has NO recency information — a tab stuck holding an old tree
      // (a gesture whose dragend never fired keeps rewriting the mirror on every
      // persist tick) would force every sibling onto that old tree, and the siblings
      // would then push it cloud-ward under fresh revs: deleted widgets resurrected
      // account-wide, tab-vs-tab layout ping-pong. Only the rev-guarded channel may
      // adopt here; the storage path remains for privacy mode / signed-out tabs,
      // where no cloud channel exists.
      if (isLayoutSyncActive()) return
      try {
        adoptOrDefer(normalize(JSON.parse(e.newValue)))
      } catch {
        /* ignore an unreadable cross-tab payload */
      }
    })

    // Cloud mode: the replicator applies REMOTE layout changes (another device, or a
    // sibling tab converging through its own realtime feed) via this same adoption
    // path — content-compare + gesture deferral, in place, no reload. The blob arrives
    // assembled from the doc cache, so it is cloned before entering the reactive
    // tree: canvas mutations must never write into the cache behind the outbox.
    registerWorkspacesAdopter((blob) => {
      try {
        adoptOrDefer(normalize(structuredClone(blob) as PersistedState))
      } catch {
        /* ignore an unreadable remote payload */
      }
    })

    // A LIVE SHARED SCREEN arrives on its own channel and replaces ONE dashboard
    // node — a splice, not the root-replacing adoptBlob, because the rest of the
    // tree belongs to this account and has nothing to do with the session.
    //
    // Deliberately does NOT resetUndo(): adoptBlob does, and firing that on every
    // peer edit would make undo useless on every OTHER screen too. (Undo on the
    // shared screen itself is disabled — see `snapshot`.)
    registerCollabAdopter((sessionId, node) => {
      const target = findByCollabId(sessionId)
      if (!target) return
      const next = {
        ...(structuredClone(node) as CollabScreenNode),
        // The local id and tags are OURS: the projection carries the owner's
        // screen id, and overwriting a guest's would orphan the node in their
        // own tree.
        id: target.id,
        collabId: sessionId,
        ...(target.collabOwned ? { collabOwned: true } : {}),
        // Ours too, and for the same reason: the projection carries no zoom, so
        // adopting one would reset a guest's view on every peer edit.
        ...(target.zoom === undefined ? {} : { zoom: target.zoom })
      } as Dashboard
      if (JSON.stringify(collabNodeOf(target)) === JSON.stringify(node)) return
      if (isGesturing()) {
        pendingCollabAdoption.set(sessionId, next)
        return
      }
      spliceDashboard(target.id, next)
    })
  }

  /** The screen bound to a live session, if this tree holds one. */
  function findByCollabId(sessionId: string): Dashboard | undefined {
    for (const ws of persisted.value.workspaces) {
      for (const d of ws.dashboards) if (d.collabId === sessionId) return d
    }
    return undefined
  }

  /** Replace one dashboard node in place, preserving its position in the tree. */
  function spliceDashboard(dashboardId: string, next: Dashboard): void {
    for (const ws of persisted.value.workspaces) {
      const i = ws.dashboards.findIndex((d) => d.id === dashboardId)
      if (i >= 0) {
        ws.dashboards[i] = next
        return
      }
    }
  }
}
