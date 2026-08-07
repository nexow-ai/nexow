// Shapes and limits for the live-screen projection.
//
// Pure and dependency-light on purpose: the routing map, the cache, the outbox
// and the driver all need these, and a cycle between any two of them would be
// very hard to see from a stack trace.

import type { DocCollection } from '~/sync/docTypes'

export type CollabRole = 'owner' | 'editor' | 'viewer'

/**
 * The collections a live session projects.
 *
 * A WHITELIST, mirrored by a CHECK constraint in migration 0129, and the list is
 * short on purpose. What is missing matters more than what is here:
 *
 *   connection   NEVER. A widget on a shared screen runs with the VIEWER's own
 *                connections; one that needs a venue the guest hasn't connected
 *                renders "connection required" rather than borrowing the owner's
 *                credentials. This is the security boundary of the feature.
 *   library      Your library is yours. A shared screen is a place you work
 *                together, not a shelf you hand over.
 *   settings /   Account-scoped. Nothing about a screen makes someone else's
 *   usage        preferences or billing telemetry a shared concern.
 *   workspaces   Geometry lives in screen_collab_layout, CAS'd on its own rev.
 */
export const COLLAB_COLLECTIONS = [
  'widget',
  'widget-version',
  'widget-chat',
  'state',
  'widget-data',
  'thumbnail',
  'link'
] as const satisfies readonly DocCollection[]

export type CollabCollection = (typeof COLLAB_COLLECTIONS)[number]

const COLLAB_SET = new Set<string>(COLLAB_COLLECTIONS)

export function isCollabCollection(collection: string): collection is CollabCollection {
  return COLLAB_SET.has(collection)
}

/** One queued or delivered projection doc. */
export interface CollabDoc {
  collection: CollabCollection
  docId: string
  data: unknown | null
  deleted?: boolean
}

/** Rows per `collab_docs_put` call. Matches the RPC's own cap. */
export const COLLAB_BATCH_MAX = 50

/**
 * Watermark skew for gap re-pulls, matching the replicator's.
 *
 * Realtime never replays, so every (re)subscribe and wake re-reads what changed
 * since `lastSeenAt - this`. The overlap re-delivers a few rows; re-applying a
 * doc is idempotent, whereas missing one is silent data loss.
 */
export const COLLAB_RESYNC_SKEW_MS = 30_000

/** Push debounce for the shared geometry. Interactive — this is what a peer's
 *  drag-release latency looks like — but slow enough that a gesture's debounce
 *  window doesn't burn a rev per frame. */
export const COLLAB_LAYOUT_DEBOUNCE_MS = 400

/** Doc flush debounce. Deliberately faster than the account outbox's slowest
 *  tiers: on a shared canvas the other person is WATCHING for the result. */
export const COLLAB_FLUSH_DEBOUNCE_MS = 250

/** The app-wide resubscribe ladder. */
export const COLLAB_RESUB_DELAYS_MS = [2_000, 5_000, 15_000, 30_000]

/** What a client believes about a session it has joined. */
export interface CollabMembership {
  sessionId: string
  role: CollabRole
  /** The session-wide switch; a viewer is read-only regardless. */
  allowEdit: boolean
  status: 'live' | 'paused' | 'ended'
  ownerId: string
  /** This account owns the session (so it also runs the mirror). */
  owned: boolean
}

/** True when this membership may change the canvas. */
export function collabCanWrite(m: CollabMembership | null | undefined): boolean {
  if (!m || m.status !== 'live') return false
  if (m.role === 'owner') return true
  return m.role === 'editor' && m.allowEdit
}
