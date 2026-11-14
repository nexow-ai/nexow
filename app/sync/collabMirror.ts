// The owner's one-way copy of a live session back into their own account.
//
// While a session is live the PROJECTION is authoritative — everyone, the owner
// included, writes only there. That is what makes echo loops structurally
// impossible rather than merely suppressed. But the owner has to end up owning
// the work, so a slow mirror copies each projected doc into their `user_docs`.
//
// IT CANNOT LOOP, by construction: it reads the projection and writes user_docs,
// never the reverse. The replicator will apply those user_docs rows and ping the
// widget stores, but a widget on a shared screen READS through the collab
// routing map, so the ping is a no-op for what is on screen.
//
// Owner only. A guest mirrors nothing — which is the whole reason leaving a
// session leaves no trace of it in their account.

import type { WidgetRecord } from '~/widgets/db'
import { cacheGet } from '~/sync/cache'
import { enqueueDoc } from '~/sync/outbox'
import { collabEntries } from '~/sync/collabCache'
import { COLLAB_COLLECTIONS, type CollabCollection } from '~/sync/collabTypes'
import { collabMembership, onCollabDocsApplied } from '~/sync/collabReplicator'
import { flushOutbox } from '~/sync/outbox'

/** Deliberately slower than anything interactive. The mirror is durability, not
 *  display: nobody is waiting for it, and batching it keeps a drag's worth of
 *  state writes from becoming a second write storm on the account feed. */
const MIRROR_DEBOUNCE_MS = 2_000

const _timers = new Map<string, ReturnType<typeof setTimeout>>()
let _unbind: (() => void) | null = null

/**
 * The owner's account already holds exactly this doc.
 *
 * Without it every mirror pass re-uploaded EVERYTHING the session projects —
 * every version of every widget on the screen — each time any one doc changed,
 * and a widget's state ticks every second or two. A session starts as a copy of
 * the owner's screen (see collabSeed), so almost all of that was a re-send of
 * what user_docs already had.
 *
 * Reference equality first: once a doc has been mirrored the account cache holds
 * the very object the projection does (enqueueDoc stores what it is given), so
 * the steady state is O(1) per doc. A doc re-delivered by the feed is a new
 * object and falls through to a value compare.
 */
function accountHolds(collection: CollabCollection, docId: string, data: unknown): boolean {
  const mine = cacheGet(collection, docId)
  if (mine === undefined) return false
  if (mine === data) return true
  try {
    return JSON.stringify(mine) === JSON.stringify(data)
  } catch {
    return false
  }
}

/** Copy everything one session currently projects into the owner's own docs. */
export function mirrorCollabSession(sessionId: string): void {
  const membership = collabMembership(sessionId)
  if (!membership?.owned) return
  for (const collection of COLLAB_COLLECTIONS) {
    for (const [docId, data] of collabEntries(sessionId, collection as CollabCollection)) {
      if (data == null) continue
      if (accountHolds(collection, docId, data)) continue
      enqueueDoc(collection, docId, data)
    }
  }
}

function schedule(sessionId: string): void {
  if (_timers.has(sessionId)) return
  _timers.set(
    sessionId,
    setTimeout(() => {
      _timers.delete(sessionId)
      mirrorCollabSession(sessionId)
    }, MIRROR_DEBOUNCE_MS)
  )
}

/** Start mirroring every session this account owns, as their docs change. */
export function startCollabMirror(): void {
  if (_unbind) return
  _unbind = onCollabDocsApplied((sessionId) => {
    if (collabMembership(sessionId)?.owned) schedule(sessionId)
  })
}

/**
 * The final sweep, on "End session".
 *
 * Mirrors everything one more time and FLUSHES, because after this the session
 * row is a tombstone and the projection is unreadable. The continuous mirror has
 * already carried everything but the last couple of seconds; this is what closes
 * that window.
 *
 * The geometry is folded back by the caller (it owns the tree), not here.
 */
export async function finalizeCollabMirror(sessionId: string): Promise<void> {
  const timer = _timers.get(sessionId)
  if (timer) {
    clearTimeout(timer)
    _timers.delete(sessionId)
  }
  mirrorCollabSession(sessionId)
  await flushOutbox()
}

/** Every widget id one session projects, for folding geometry back into the
 *  owner's screen node. */
export function collabMirroredWidgets(sessionId: string): WidgetRecord[] {
  return collabEntries<WidgetRecord>(sessionId, 'widget').map(([, rec]) => rec)
}

export function stopCollabMirror(): void {
  for (const timer of _timers.values()) clearTimeout(timer)
  _timers.clear()
  _unbind?.()
  _unbind = null
}
