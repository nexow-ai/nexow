// Joining and leaving a live shared screen — the lifecycle that ties the socket,
// the projection and the canvas together.
//
// ORDER MATTERS, and every step below is load-bearing:
//
//   1. read membership     so the outbox's writability guard and the driver's
//                          viewer check have an answer before any write can be
//                          queued;
//   2. hydrate the docs    so a widget's records look UNLOADED rather than
//                          ABSENT — every caller reads undefined as "deleted";
//   3. register the routes so the first read of a shared widget goes to the
//                          projection and not to this account's store;
//   4. read the layout     so nothing is pushed before the row has been seen
//                          (the `_reconciled` gate);
//   5. splice the screen   only now is it safe for the canvas to mount it.
//
// The guest's node is spliced into a synthetic workspace and is never persisted
// (see contentBlob). The owner's node already exists in their tree and is simply
// tagged, which is what makes their pointer node re-bind on any device.

import { computed, ref } from 'vue'
import type { Database } from '~/types/database.types'
import type { Dashboard } from '~/composables/widgets/useDashboards'
import { adoptCollabScreen } from '~/sync/collabAdopt'
import { bindCollabLayoutClient, startCollabLayoutSync, stopCollabLayoutSync } from '~/sync/collabLayoutSync'
import { bindCollabOutbox, flushAllCollabOutboxes } from '~/sync/collabOutbox'
import { seedCollabSession } from '~/sync/collabSeed'
import {
  bindCollabReplicator,
  collabMembership,
  setCollabMembership,
  startCollabDocs,
  stopCollabDocs
} from '~/sync/collabReplicator'
import { collabCanWrite, type CollabMembership } from '~/sync/collabTypes'
import { isCloudMode } from '~/sync/mode'
import { onWake } from '~/sync/wake'

/** Sessions this tab has joined, and what we know about each. */
const _joined = ref<Record<string, CollabMembership>>({})
let _bound = false
let _wakeBound = false

export function useCollabScreens() {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()
  const collab = useScreenCollab()

  function bind(): void {
    if (_bound) return
    _bound = true
    bindCollabLayoutClient(supabase)
    bindCollabReplicator(supabase)
    // The outbox asks this before every flush. Reading membership live (rather
    // than capturing it) is what makes a mid-flight demotion to viewer, a pause,
    // or an ended session drop the queue instead of firing doomed writes.
    bindCollabOutbox(supabase, (sessionId) => collabCanWrite(collabMembership(sessionId)))
    if (!_wakeBound) {
      _wakeBound = true
      // A tab that slept through a removal must find out at wake, not at the next
      // failed write. Re-reading membership also re-arms the writability guard.
      onWake(() => {
        void flushAllCollabOutboxes()
        for (const sessionId of Object.keys(_joined.value)) void refreshMembership(sessionId)
      })
    }
  }

  /** Re-read what we are allowed to do here, and leave cleanly if the answer is
   *  "nothing". */
  async function refreshMembership(sessionId: string): Promise<CollabMembership | null> {
    const info = await collab.info(sessionId)
    if (!info || !info.canJoin) {
      await leave(sessionId)
      return null
    }
    const membership: CollabMembership = {
      sessionId,
      role: info.role ?? 'viewer',
      allowEdit: info.allowEdit,
      status: info.status,
      ownerId: info.ownerId ?? '',
      owned: info.ownerId === auth.userId.value
    }
    setCollabMembership(membership)
    _joined.value = { ..._joined.value, [sessionId]: membership }
    return membership
  }

  /**
   * Join a session and make its screen usable.
   *
   * `place` puts the session's node where the screen should live: the owner
   * merges it into their existing screen, a guest mints a fresh ephemeral one.
   * `fromRow` says whether the node IS the session's stored geometry or only a
   * placeholder for a row that does not exist yet — an owner must never take
   * geometry from a placeholder (see the fallback below).
   * Returns false when the session cannot be joined — which is an ANSWER, not an
   * error: the caller renders "this session has ended" rather than a blank canvas.
   */
  async function join(
    sessionId: string,
    place: (node: Dashboard, fromRow: boolean) => void
  ): Promise<boolean> {
    if (!isCloudMode() || !auth.userId.value) return false
    bind()

    const membership = await refreshMembership(sessionId)
    if (!membership) return false

    // Docs BEFORE layout: the layout names widget ids, and a canvas that mounts a
    // box whose records have not hydrated renders it as a widget that was deleted.
    if (!(await startCollabDocs(sessionId))) {
      stopCollabDocs(sessionId)
      return false
    }

    let placed = false
    const ok = await startCollabLayoutSync(sessionId, (node) => {
      if (!placed) {
        placed = true
        place(
          {
            ...(node as Dashboard),
            collabId: sessionId,
            ...(membership.owned ? { collabOwned: true } : {})
          },
          true
        )
        return
      }
      adoptCollabScreen(sessionId, node)
    })
    if (!ok) {
      // A layout row we could not READ must never be pushed over. Back out
      // entirely rather than leaving a half-joined session that would.
      await leave(sessionId)
      return false
    }

    // A session whose row does not exist yet never fires the adopt callback, so
    // the node has to be placed here instead — flagged `fromRow: false`, because
    // it is a placeholder, not the session's geometry. A guest renders it as an
    // empty screen. The OWNER must not take geometry from it: their callers
    // assign the node over their real screen, and `widgets: []` there is what
    // used to wipe every widget on the screen being shared.
    if (!placed) {
      placed = true
      place(
        {
          id: sessionId,
          name: '',
          widgets: [],
          collabId: sessionId,
          ...(membership.owned ? { collabOwned: true } : {})
        },
        false
      )
    }
    return true
  }

  /**
   * Copy the owner's screen into a session this client has JUST created — its
   * widgets' docs, then its geometry — so `join` re-binds the screen to a
   * projection that already holds it. MUST run before `join` on go-live: a new
   * session's projection is empty, and joining an empty one is what used to wipe
   * the shared screen. False means the projection may be partial; end the session
   * rather than join it.
   */
  async function seed(sessionId: string, screen: Dashboard): Promise<boolean> {
    if (!isCloudMode() || !auth.userId.value) return false
    return seedCollabSession(supabase, sessionId, screen)
  }

  /** Leave one session. For a guest this removes every trace: nothing of a shared
   *  screen ever entered their own store. */
  async function leave(sessionId: string): Promise<void> {
    // Flush first — a collaborator's last edit should land before we stop being
    // allowed to send it.
    await flushAllCollabOutboxes()
    stopCollabLayoutSync(sessionId)
    stopCollabDocs(sessionId)
    const { [sessionId]: _gone, ...rest } = _joined.value
    _joined.value = rest
  }

  async function leaveAll(): Promise<void> {
    for (const sessionId of Object.keys(_joined.value)) await leave(sessionId)
  }

  return {
    joined: computed(() => _joined.value),
    membership: (sessionId: string) => _joined.value[sessionId] ?? null,
    canWrite: (sessionId: string) => collabCanWrite(_joined.value[sessionId]),
    seed,
    join,
    leave,
    leaveAll,
    refreshMembership
  }
}

/** Test/teardown hook. */
export function __resetCollabScreens(): void {
  _joined.value = {}
  _bound = false
  _wakeBound = false
}
