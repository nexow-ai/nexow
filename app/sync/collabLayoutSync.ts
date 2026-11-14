// The shared screen's GEOMETRY: one row, compare-and-set on `rev`, realtime.
//
// A structural copy of ~/sync/layoutSync with `session_id` in place of `user_id`,
// and the reasoning in migration 0062 applies unchanged — it is worth re-reading
// before touching any of this:
//
//   * `rev` ORDERS writes. It does NOT identify the writer. Conflating the two is
//     the bug 0062 exists to fix: a device that lost a CAS then received its
//     rival's row, mistook the number for its own echo, discarded it, and diverged
//     permanently.
//   * `origin` (device:tab) identifies the WRITER, so a client recognises its own
//     echo by identity.
//   * A caller that did not win must re-read — the returned layout IS current —
//     and re-apply its change on top rather than pushing again blindly.
//
// THE `_reconciled` GATE IS MANDATORY. A client that has not successfully READ the
// row must never push: a failed initial fetch followed by a push of a fresh or
// empty node would destroy the screen for everyone in the session at once. This is
// the single most important invariant in the file.

import type { RealtimeChannel } from '@supabase/supabase-js'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import type { Dashboard } from '~/composables/widgets/useDashboards'
import { COLLAB_LAYOUT_DEBOUNCE_MS, COLLAB_RESUB_DELAYS_MS } from '~/sync/collabTypes'
import { originId } from '~/sync/outbox'
import { onWake } from '~/sync/wake'

// Typed from the SDK rather than `ReturnType<typeof useSupabaseClient>`: this module
// is reachable from ~/widgets/db, which is imported outside Nuxt's auto-import
// context (tests, server utils) where that helper's type does not resolve.
type Client = SupabaseClient<Database>

/** A screen node as the projection stores it: a Dashboard minus the local-only
 *  tags that say which session it belongs to. */
export type CollabScreenNode = Omit<Dashboard, 'collabId' | 'collabOwned'>

/** The node a live session's row carries: the screen minus the local-only tags
 *  that say which session it belongs to, and minus the zoom — a live session
 *  shares the LAYOUT, not how close each person is sitting to it. One helper for
 *  every writer (the persist watcher, and the seed that fills a new session), so
 *  the row never holds two shapes of the same screen. */
export function collabNodeOf(d: Dashboard): CollabScreenNode {
  const { collabId: _id, collabOwned: _owned, zoom: _zoom, ...node } = d
  return node
}

export type CollabPushOutcome = 'noop' | 'pushed' | 'adopted' | 'retry'

interface Entry {
  sessionId: string
  rev: number
  /** We have READ the row at least once. Nothing pushes before this. */
  reconciled: boolean
  /** Canonical JSON of the last node we successfully pushed, so an identical
   *  CAS loss (a sibling tab's echo) converges silently. */
  lastPushed: string
  pending: CollabScreenNode | null
  timer: ReturnType<typeof setTimeout> | null
  channel: RealtimeChannel | null
  gen: number
  attempt: number
  resubTimer: ReturnType<typeof setTimeout> | null
  unbindWake: (() => void) | null
  adopt: (node: CollabScreenNode, rev: number) => void
}

const _entries = new Map<string, Entry>()
let _client: Client | null = null

export function bindCollabLayoutClient(client: Client): void {
  _client = client
}

const canonical = (node: CollabScreenNode) => JSON.stringify(node)

function entryOf(sessionId: string): Entry | undefined {
  return _entries.get(sessionId)
}

export function isCollabLayoutActive(sessionId: string): boolean {
  return !!_entries.get(sessionId)?.reconciled
}

export function collabLayoutRev(sessionId: string): number {
  return _entries.get(sessionId)?.rev ?? 0
}

/**
 * Read the authoritative row and adopt it if it is newer.
 *
 * Returns false when the read FAILED, which callers must treat as "do nothing" —
 * never as "there is nothing there". `recoverOrphanWidgets` depends on that
 * distinction to avoid deleting a collaborator's widgets.
 */
export async function refetchCollabLayout(sessionId: string, force = false): Promise<boolean> {
  const entry = entryOf(sessionId)
  const client = _client
  if (!entry || !client) return false
  const { data, error } = await client
    .from('screen_collab_layout')
    .select('layout, rev, origin')
    .eq('session_id', sessionId)
    .maybeSingle()
  if (error) return false
  if (!data) {
    // No row yet: the session was created but nobody has pushed geometry. That is
    // a legitimate, fully-read state — the first push will insert.
    entry.reconciled = true
    return true
  }
  const rev = Number(data.rev ?? 0)
  entry.reconciled = true
  if (rev > entry.rev || force) {
    entry.rev = rev
    entry.adopt(data.layout as unknown as CollabScreenNode, rev)
  }
  return true
}

/** True when the row has been read recently enough to judge what is placed on it.
 *  A failed read answers false, so the caller can refuse to act. */
export async function ensureCollabLayoutFresh(sessionId: string): Promise<boolean> {
  return refetchCollabLayout(sessionId)
}

/** Queue a geometry push. Debounced; the newest node wins. */
export function queueCollabPush(sessionId: string, node: CollabScreenNode): void {
  const entry = entryOf(sessionId)
  if (!entry || !entry.reconciled) return
  // An unchanged node is not a write. Without this, every unrelated re-render of
  // the workspace tree would burn a rev and fan out to everyone in the session.
  if (canonical(node) === entry.lastPushed) return
  entry.pending = node
  if (entry.timer) return
  entry.timer = setTimeout(() => {
    entry.timer = null
    void flushCollabPush(sessionId)
  }, COLLAB_LAYOUT_DEBOUNCE_MS)
}

export async function flushCollabPush(sessionId: string): Promise<CollabPushOutcome> {
  const entry = entryOf(sessionId)
  const client = _client
  if (!entry || !client || !entry.reconciled) return 'noop'
  const node = entry.pending
  if (!node) return 'noop'
  entry.pending = null

  const sent = canonical(node)
  const { data, error } = await client.rpc('push_collab_layout', {
    p_session: sessionId,
    p_layout: node as unknown as Database['public']['Tables']['screen_collab_layout']['Row']['layout'],
    p_expected_rev: entry.rev,
    p_origin: originId()
  })
  if (error) {
    // Keep the intent so the next flush retries it — unless a newer edit has
    // already replaced it, which is a better version of the same intent.
    if (!entry.pending) entry.pending = node
    return 'retry'
  }

  const row = Array.isArray(data) ? data[0] : data
  if (!row) return 'retry'
  const rev = Number(row.rev ?? 0)
  if (row.won) {
    entry.rev = rev
    entry.lastPushed = sent
    return 'pushed'
  }

  // Lost the CAS. If the winner's layout is IDENTICAL to ours this is a sibling
  // tab's echo racing us — take the rev and say nothing, rather than bouncing the
  // canvas through an adoption that changes nothing visible.
  const winner = row.layout as unknown as CollabScreenNode
  entry.rev = rev
  if (canonical(winner) === sent) {
    entry.lastPushed = sent
    return 'pushed'
  }
  entry.lastPushed = canonical(winner)
  entry.adopt(winner, rev)
  return 'adopted'
}

function subscribe(entry: Entry): void {
  const client = _client
  if (!client) return
  const gen = ++entry.gen
  const channel = client.channel(`collab-layout:${entry.sessionId}:${gen}`)
  entry.channel = channel

  channel
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'screen_collab_layout',
        filter: `session_id=eq.${entry.sessionId}`
      },
      (payload) => {
        if (gen !== entry.gen || entry.channel !== channel) return
        const row = payload.new as { rev?: number; origin?: string; layout?: unknown } | null
        if (!row) return
        // Our own echo: advance the rev, adopt nothing. Recognised by WRITER
        // identity, never by number (0062).
        if (row.origin && row.origin === originId()) {
          entry.rev = Math.max(entry.rev, Number(row.rev ?? 0))
          return
        }
        const rev = Number(row.rev ?? 0)
        if (rev <= entry.rev) return
        entry.rev = rev
        entry.lastPushed = canonical(row.layout as CollabScreenNode)
        entry.adopt(row.layout as CollabScreenNode, rev)
      }
    )
    .subscribe((status) => {
      if (gen !== entry.gen || entry.channel !== channel) return
      if (status === 'SUBSCRIBED') {
        entry.attempt = 0
        // Realtime never replays what was missed while we were away, so every
        // (re)subscribe re-reads the row. This is the actual gap-recovery path.
        void refetchCollabLayout(entry.sessionId)
        return
      }
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        scheduleResubscribe(entry)
      }
    })

  if (!entry.unbindWake) {
    entry.unbindWake = onWake(() => {
      void refetchCollabLayout(entry.sessionId)
      const state = (entry.channel as unknown as { state?: string } | null)?.state
      // The backoff timer may itself have been frozen while the tab slept.
      if (state !== 'joined' && state !== 'joining') subscribe(entry)
      else if (entry.pending) void flushCollabPush(entry.sessionId)
    })
  }
}

function scheduleResubscribe(entry: Entry): void {
  if (entry.resubTimer) return
  const delay = COLLAB_RESUB_DELAYS_MS[Math.min(entry.attempt, COLLAB_RESUB_DELAYS_MS.length - 1)]!
  entry.attempt++
  entry.resubTimer = setTimeout(() => {
    entry.resubTimer = null
    if (!_entries.has(entry.sessionId)) return
    const stale = entry.channel
    if (stale && _client) void _client.removeChannel(stale)
    entry.channel = null
    subscribe(entry)
  }, delay)
}

/**
 * Start syncing one session's geometry.
 *
 * Resolves only once the row has been READ — callers (and the canvas) must not
 * treat a shared screen as usable before that, or an empty node could be pushed
 * over a populated one.
 */
export async function startCollabLayoutSync(
  sessionId: string,
  adopt: (node: CollabScreenNode, rev: number) => void
): Promise<boolean> {
  const existing = _entries.get(sessionId)
  if (existing) {
    existing.adopt = adopt
    return existing.reconciled
  }
  const entry: Entry = {
    sessionId,
    rev: 0,
    reconciled: false,
    lastPushed: '',
    pending: null,
    timer: null,
    channel: null,
    gen: 0,
    attempt: 0,
    resubTimer: null,
    unbindWake: null,
    adopt
  }
  _entries.set(sessionId, entry)
  const ok = await refetchCollabLayout(sessionId)
  subscribe(entry)
  return ok
}

export function stopCollabLayoutSync(sessionId: string): void {
  const entry = _entries.get(sessionId)
  if (!entry) return
  entry.gen++
  if (entry.timer) clearTimeout(entry.timer)
  if (entry.resubTimer) clearTimeout(entry.resubTimer)
  entry.unbindWake?.()
  if (entry.channel && _client) void _client.removeChannel(entry.channel)
  _entries.delete(sessionId)
}

/** Test/teardown hook. */
export function __resetCollabLayoutSync(): void {
  for (const id of [..._entries.keys()]) stopCollabLayoutSync(id)
  _client = null
}
