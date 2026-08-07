// The doc feed of a live shared screen: hydrate, listen, catch up.
//
// Mirrors ~/sync/replicator's shape, including the rule that matters most:
//
//   POSTGRES_CHANGES PAYLOADS ARE ADVISORY. Row data is never consumed from the
//   event, because large rows (a widget version is code) truncate at the realtime
//   record cap — a truncated payload applied verbatim would silently corrupt the
//   widget for everyone. Every event just schedules a watermark delta pull.
//
// RLS on screen_collab_docs is the delivery boundary, so the session filter here
// is routing, not security: a non-member's socket receives nothing regardless.

import type { RealtimeChannel } from '@supabase/supabase-js'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import {
  COLLAB_RESUB_DELAYS_MS,
  COLLAB_RESYNC_SKEW_MS,
  isCollabCollection,
  type CollabCollection,
  type CollabDoc,
  type CollabMembership
} from '~/sync/collabTypes'
import {
  collabApplyRow,
  collabDropSession,
  collabHydrated,
  collabReplaceAll,
  collabWatermark,
  collabWidgetIds
} from '~/sync/collabCache'
import { discardCollabOutbox, flushCollabOutbox } from '~/sync/collabOutbox'
import { clearCollabRouting, registerCollabWidgets, setCollabRole } from '~/sync/collabRouting'
import { dropCollabCodec } from '~/sync/collabDb'
import { onWake } from '~/sync/wake'

// Typed from the SDK rather than `ReturnType<typeof useSupabaseClient>`: this module
// is reachable from ~/widgets/db, which is imported outside Nuxt's auto-import
// context (tests, server utils) where that helper's type does not resolve.
type Client = SupabaseClient<Database>

interface Feed {
  sessionId: string
  channel: RealtimeChannel | null
  gen: number
  attempt: number
  resubTimer: ReturnType<typeof setTimeout> | null
  pullTimer: ReturnType<typeof setTimeout> | null
  pulling: boolean
  unbindWake: (() => void) | null
}

const _feeds = new Map<string, Feed>()
const _memberships = new Map<string, CollabMembership>()
const _listeners = new Set<(sessionId: string, collections: Set<CollabCollection>) => void>()
let _client: Client | null = null

export function bindCollabReplicator(client: Client): void {
  _client = client
}

/** What we currently believe about a session. The outbox's writability guard and
 *  the driver's viewer check both read through here. */
export function collabMembership(sessionId: string): CollabMembership | null {
  return _memberships.get(sessionId) ?? null
}

export function setCollabMembership(m: CollabMembership): void {
  _memberships.set(m.sessionId, m)
  const writable = m.status === 'live' && (m.role === 'owner' || (m.role === 'editor' && m.allowEdit))
  setCollabRole(m.sessionId, m.role, writable)
}

export function collabSessionIds(): string[] {
  return [..._feeds.keys()]
}

/** Notified after remote docs land, so stores can invalidate. Collections are
 *  passed so a listener can ignore changes it doesn't render. */
export function onCollabDocsApplied(
  fn: (sessionId: string, collections: Set<CollabCollection>) => void
): () => void {
  _listeners.add(fn)
  return () => _listeners.delete(fn)
}

function notify(sessionId: string, collections: Set<CollabCollection>): void {
  if (!collections.size) return
  for (const fn of _listeners) {
    try {
      fn(sessionId, collections)
    } catch (err) {
      console.error('[nexow] collab docs applied', err)
    }
  }
}

function toDoc(row: Record<string, unknown>): (CollabDoc & { updatedAt?: string }) | null {
  const collection = String(row.collection ?? '')
  const docId = String(row.doc_id ?? '')
  if (!docId || !isCollabCollection(collection)) return null
  return {
    collection,
    docId,
    data: row.data ?? null,
    deleted: row.deleted === true,
    ...(typeof row.updated_at === 'string' ? { updatedAt: row.updated_at } : {})
  }
}

/** Everything, keyset-paginated on updated_at — never OFFSET, which drifts under
 *  concurrent writes. */
async function fetchSince(
  sessionId: string,
  since: string
): Promise<(CollabDoc & { updatedAt?: string })[] | null> {
  const client = _client
  if (!client) return null
  const out: (CollabDoc & { updatedAt?: string })[] = []
  let cursor = since
  for (let page = 0; page < 50; page++) {
    let query = client
      .from('screen_collab_docs')
      .select('collection, doc_id, data, deleted, updated_at')
      .eq('session_id', sessionId)
      .order('updated_at', { ascending: true })
      .limit(500)
    if (cursor) query = query.gt('updated_at', cursor)
    const { data, error } = await query
    if (error) return null
    const rows = data ?? []
    for (const raw of rows) {
      const doc = toDoc(raw as unknown as Record<string, unknown>)
      if (doc) out.push(doc)
    }
    if (rows.length < 500) break
    const last = rows[rows.length - 1] as unknown as { updated_at?: string }
    if (!last?.updated_at || last.updated_at === cursor) break
    cursor = last.updated_at
  }
  return out
}

/**
 * Pull what changed since the watermark, minus a skew.
 *
 * The overlap re-delivers a few rows; re-applying a doc is idempotent, whereas
 * missing one is silent data loss — and realtime never replays.
 */
async function deltaPull(sessionId: string): Promise<boolean> {
  const feed = _feeds.get(sessionId)
  if (!feed || feed.pulling) return false
  feed.pulling = true
  try {
    const watermark = collabWatermark(sessionId)
    const since = watermark
      ? new Date(new Date(watermark).getTime() - COLLAB_RESYNC_SKEW_MS).toISOString()
      : ''
    const rows = await fetchSince(sessionId, since)
    if (!rows) return false
    const touched = new Set<CollabCollection>()
    for (const row of rows) {
      collabApplyRow(sessionId, row)
      touched.add(row.collection)
    }
    // The routing map must know about a widget BEFORE anything reads it, or the
    // read falls through to the account store and returns undefined — which every
    // caller reads as "deleted".
    registerCollabWidgets(sessionId, collabWidgetIds(sessionId))
    notify(sessionId, touched)
    return true
  } finally {
    feed.pulling = false
  }
}

/** Coalesce the burst of advisory events a batched write produces into one pull. */
function schedulePull(sessionId: string): void {
  const feed = _feeds.get(sessionId)
  if (!feed || feed.pullTimer) return
  feed.pullTimer = setTimeout(() => {
    feed.pullTimer = null
    void deltaPull(sessionId)
  }, 120)
}

function subscribe(feed: Feed): void {
  const client = _client
  if (!client) return
  const gen = ++feed.gen
  const channel = client.channel(`collab-docs:${feed.sessionId}:${gen}`)
  feed.channel = channel

  channel
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'screen_collab_docs',
        filter: `session_id=eq.${feed.sessionId}`
      },
      () => {
        if (gen !== feed.gen || feed.channel !== channel) return
        // ADVISORY ONLY — see the header. Never read payload.new here.
        schedulePull(feed.sessionId)
      }
    )
    .subscribe((status) => {
      if (gen !== feed.gen || feed.channel !== channel) return
      if (status === 'SUBSCRIBED') {
        feed.attempt = 0
        void deltaPull(feed.sessionId)
        return
      }
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        scheduleResubscribe(feed)
      }
    })

  if (!feed.unbindWake) {
    feed.unbindWake = onWake(() => {
      void deltaPull(feed.sessionId)
      void flushCollabOutbox(feed.sessionId)
      const state = (feed.channel as unknown as { state?: string } | null)?.state
      if (state !== 'joined' && state !== 'joining') subscribe(feed)
    })
  }
}

function scheduleResubscribe(feed: Feed): void {
  if (feed.resubTimer) return
  const delay = COLLAB_RESUB_DELAYS_MS[Math.min(feed.attempt, COLLAB_RESUB_DELAYS_MS.length - 1)]!
  feed.attempt++
  feed.resubTimer = setTimeout(() => {
    feed.resubTimer = null
    if (!_feeds.has(feed.sessionId)) return
    const stale = feed.channel
    if (stale && _client) void _client.removeChannel(stale)
    feed.channel = null
    subscribe(feed)
  }, delay)
}

/**
 * Start a session's doc feed, hydrating fully first.
 *
 * Resolves only after hydration AND route registration — the canvas must not
 * mount a shared screen before that, because until then a widget's records look
 * absent rather than unloaded.
 */
export async function startCollabDocs(sessionId: string): Promise<boolean> {
  if (_feeds.has(sessionId)) return collabHydrated(sessionId)
  const feed: Feed = {
    sessionId,
    channel: null,
    gen: 0,
    attempt: 0,
    resubTimer: null,
    pullTimer: null,
    pulling: false,
    unbindWake: null
  }
  _feeds.set(sessionId, feed)

  const rows = await fetchSince(sessionId, '')
  if (!rows) {
    _feeds.delete(sessionId)
    return false
  }
  collabReplaceAll(sessionId, rows)
  registerCollabWidgets(sessionId, collabWidgetIds(sessionId))
  subscribe(feed)
  return true
}

/** Tear one session down completely. For a guest this is the whole cleanup:
 *  nothing of a shared screen ever entered their own store. */
export function stopCollabDocs(sessionId: string): void {
  const feed = _feeds.get(sessionId)
  if (feed) {
    feed.gen++
    if (feed.resubTimer) clearTimeout(feed.resubTimer)
    if (feed.pullTimer) clearTimeout(feed.pullTimer)
    feed.unbindWake?.()
    if (feed.channel && _client) void _client.removeChannel(feed.channel)
    _feeds.delete(sessionId)
  }
  discardCollabOutbox(sessionId)
  clearCollabRouting(sessionId)
  dropCollabCodec(sessionId)
  collabDropSession(sessionId)
  _memberships.delete(sessionId)
}

export function collabDocsReady(sessionId: string): boolean {
  return collabHydrated(sessionId)
}

/** Test/teardown hook. */
export function __resetCollabReplicator(): void {
  for (const id of [..._feeds.keys()]) stopCollabDocs(id)
  _memberships.clear()
  _listeners.clear()
  _client = null
}
