// The realtime side of a PUBLIC widget's live room (see migration 0127 and
// ctx.room in app/widgets/sandbox.ts): one Supabase channel per LINEAGE,
// carrying three signals —
//
//   changes   postgres_changes on widget_room_items (the durable shared board).
//             RLS on that table is the delivery boundary: the audience predicate
//             decides server-side who receives what; the lineage filter here is
//             routing, not security.
//   events    ephemeral broadcast between participants (cursor blips, game
//             pings). Not stored, not replayed, validated defensively on
//             receive — broadcast topics carry no access control of their own.
//   members   socket presence. Only participants who CONSENTED to the live
//             session are tracked (see useWidgetRoomGrants); everyone else
//             receives the roster without appearing in it.
//
// Registry shape: one shared, ref-counted entry per lineage (useAssetSocial —
// two widgets running copies of the same published widget share one channel;
// a second `.channel(sameTopic)` racing `.on()` would throw). Resilience:
// STABLE topic + generation guard + capped-backoff resubscribe + onWake
// force-rejoin (useDevices.joinPresence / liveChannel.ts — but liveChannel
// itself is unusable here: it appends a per-subscribe seq to the topic, which
// would put each resubscribe in a different room than the other participants).
// Realtime never replays missed events, so every (re)SUBSCRIBE and wake pulls
// rows changed since the last one seen and delivers them as ordinary changes.

import type { RealtimeChannel } from '@supabase/supabase-js'
import type { Ref } from 'vue'
import type { Database } from '~/types/database.types'
import type { WidgetRoomItem, WidgetRoomMember } from '~/widgets/sandbox'
import { onWake } from '~/sync/wake'

/** A durable change delivered to consumers; `deleted` marks removals. */
export type WidgetRoomChange = WidgetRoomItem & { deleted?: boolean }

export interface WidgetRoomConsumer {
  onChange?: (item: WidgetRoomChange) => void
  onEvent?: (event: string, payload: unknown, from: WidgetRoomMember | null) => void
  onMembers?: (members: WidgetRoomMember[]) => void
}

export interface WidgetRoomHandle {
  /** Fire an ephemeral event to everyone currently in the room. */
  send: (event: string, payload: unknown, from: WidgetRoomMember | null) => boolean
  /** The roster as last known — synchronous, empty until the first sync. */
  members: () => WidgetRoomMember[]
  /** The roster, waiting (briefly) for the first presence sync when the
   *  channel was only just joined. Never rejects. */
  roster: () => Promise<WidgetRoomMember[]>
  /** Start presence-tracking this viewer (after the join consent). Idempotent. */
  track: (user: WidgetRoomMember) => void
  release: () => void
}

/** Broadcast payload caps — receive-side validation, since broadcast topics are
 *  reachable by anyone holding the anon key. */
const EVENT_NAME_MAX = 64
const EVENT_PAYLOAD_MAX = 8192
/** Resubscribe backoff, the app-wide ladder. */
const RESUB_DELAYS_MS = [2_000, 5_000, 15_000, 30_000]
/** How long ctx.room.members() waits for the first presence sync before
 *  answering with whatever it has. */
const ROSTER_WAIT_MS = 3_000
/** Watermark skew for gap re-pulls (replicator.ts precedent). */
const RESYNC_SKEW_MS = 30_000

type SupabaseClientT = ReturnType<typeof useSupabaseClient<Database>>

interface RoomEntry {
  lineageId: string
  refCount: number
  channel: RealtimeChannel | null
  gen: number
  attempt: number
  resubTimer: ReturnType<typeof setTimeout> | null
  unbindWake: (() => void) | null
  consumers: Set<WidgetRoomConsumer>
  members: Ref<WidgetRoomMember[]>
  /** The viewer to present in the roster — set only after the join consent. */
  trackUser: WidgetRoomMember | null
  /** Newest updated_at (ms) delivered, the gap-recovery watermark. */
  lastSeenAt: number
  /** Newest updated_at (ms) delivered PER KEY. A resync query is a snapshot
   *  taken before the live events that race its response, so without this a
   *  re-delivered older row would roll a key back under the widget. */
  seenKeys: Map<string, number>
  /** Resolves on the first roster rebuild after a (re)subscribe — what an
   *  immediate ctx.room.members() waits for instead of reading an empty ref. */
  synced: Promise<void> | null
  resolveSynced: (() => void) | null
}

const registry = new Map<string, RoomEntry>()

function toMember(raw: unknown): WidgetRoomMember | null {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  if (typeof r.id !== 'string' || !r.id) return null
  return {
    id: r.id,
    username: typeof r.username === 'string' ? r.username : null,
    name: typeof r.name === 'string' ? r.name : null,
    avatarUrl: typeof r.avatarUrl === 'string' ? r.avatarUrl : null
  }
}

function toChange(row: Record<string, unknown>, deleted: boolean): WidgetRoomChange | null {
  if (typeof row.key !== 'string' || !row.key) return null
  const at = typeof row.updated_at === 'string' ? new Date(row.updated_at).getTime() : Date.now()
  return {
    key: row.key,
    value: deleted ? null : (row.value as unknown) ?? null,
    authorId: typeof row.author_id === 'string' ? row.author_id : null,
    updatedAt: Number.isFinite(at) ? at : Date.now(),
    ...(deleted ? { deleted: true } : {})
  }
}

function deliverChange(entry: RoomEntry, change: WidgetRoomChange): void {
  // Per-key ordering: a resync row older than (or equal to) what this key has
  // already delivered is a duplicate from the 30s skew, or a snapshot the live
  // feed has already overtaken. Dropping it keeps the widget's board monotonic.
  const seen = entry.seenKeys.get(change.key)
  if (seen !== undefined && change.updatedAt <= seen) return
  entry.seenKeys.set(change.key, change.updatedAt)
  if (change.updatedAt > entry.lastSeenAt) entry.lastSeenAt = change.updatedAt
  for (const c of entry.consumers) {
    try { c.onChange?.(change) } catch (err) { console.error('[nexow] widget room onChange', err) }
  }
}

function deliverMembers(entry: RoomEntry): void {
  const members = entry.members.value
  for (const c of entry.consumers) {
    try { c.onMembers?.(members) } catch (err) { console.error('[nexow] widget room onMembers', err) }
  }
}

/** Pull rows that changed while we were not listening and hand them to
 *  consumers as ordinary changes. Removals come back too — they are tombstone
 *  rows (deleted = true), not absences — so a delete that happened while the
 *  widget was paused still reaches it. */
async function resync(entry: RoomEntry, supabase: SupabaseClientT): Promise<void> {
  try {
    const since = new Date(Math.max(0, entry.lastSeenAt - RESYNC_SKEW_MS)).toISOString()
    const { data } = await supabase
      .from('widget_room_items')
      .select('key, value, author_id, updated_at, deleted')
      .eq('lineage_id', entry.lineageId)
      .gt('updated_at', since)
      .order('updated_at', { ascending: true })
      .limit(200)
    for (const row of data ?? []) {
      const r = row as unknown as Record<string, unknown>
      const change = toChange(r, r.deleted === true)
      if (change) deliverChange(entry, change)
    }
  } catch {
    // Gap recovery is best-effort; the next change or wake retries it.
  }
}

function maybeTrack(entry: RoomEntry): void {
  const ch = entry.channel
  if (!ch || !entry.trackUser) return
  // track() is meaningful only once SUBSCRIBED; the status callback re-calls us.
  if ((ch as unknown as { state?: string }).state !== 'joined') return
  void ch.track({ ...entry.trackUser })
}

function scheduleResub(entry: RoomEntry, supabase: SupabaseClientT): void {
  if (entry.resubTimer || entry.refCount <= 0) return
  const delay = RESUB_DELAYS_MS[Math.min(entry.attempt, RESUB_DELAYS_MS.length - 1)] ?? 30_000
  entry.attempt += 1
  entry.resubTimer = setTimeout(() => {
    entry.resubTimer = null
    rebind(entry, supabase)
  }, delay)
}

function rebind(entry: RoomEntry, supabase: SupabaseClientT): void {
  // Detach BEFORE removeChannel: realtime-js delivers a final CLOSED to the
  // removed channel's own callback, and the generation guard must already see
  // a different channel/gen by then.
  const old = entry.channel
  entry.channel = null
  if (old) void supabase.removeChannel(old)
  join(entry, supabase)
}

function join(entry: RoomEntry, supabase: SupabaseClientT): void {
  const gen = ++entry.gen
  // STABLE topic — every participant of this lineage must land on the same
  // string, so no per-subscribe seq here (collisions are handled by the
  // registry + generation guard instead).
  const channel = supabase.channel(`widget-room:${entry.lineageId}`, {
    config: {
      presence: { key: entry.trackUser?.id ?? `anon-${gen}-${Math.random().toString(36).slice(2, 8)}` },
      broadcast: { self: false, ack: false }
    }
  })
  entry.channel = channel

  channel
    .on('postgres_changes', {
      event: '*',
      schema: 'public',
      table: 'widget_room_items',
      filter: `lineage_id=eq.${entry.lineageId}`
    }, (payload) => {
      if (gen !== entry.gen || entry.channel !== channel) return
      // A removal normally arrives as an UPDATE carrying `deleted: true` (the
      // tombstone — Realtime applies RLS to updates but not to deletes, so the
      // server never hard-deletes a live key). A real DELETE event can still
      // turn up for a purged tombstone or an account cascade; treat it the same.
      const hardDelete = payload.eventType === 'DELETE'
      const row = (hardDelete ? payload.old : payload.new) as Record<string, unknown>
      if (!row) return
      const deleted = hardDelete || row.deleted === true
      const change = toChange(row, deleted)
      if (!change) return
      // Payloads are advisory (they truncate at the record cap): a row that
      // arrives without its value is re-read before delivery.
      if (!deleted && (change.value === null || change.value === undefined) && change.key) {
        void supabase
          .from('widget_room_items')
          .select('key, value, author_id, updated_at, deleted')
          .eq('lineage_id', entry.lineageId)
          .eq('key', change.key)
          .maybeSingle()
          .then(({ data }) => {
            if (gen !== entry.gen) return
            const r = data as unknown as Record<string, unknown> | null
            const fresh = r ? toChange(r, r.deleted === true) : null
            deliverChange(entry, fresh ?? change)
          })
        return
      }
      deliverChange(entry, change)
    })
    .on('broadcast', { event: 'widget' }, ({ payload }) => {
      if (gen !== entry.gen || entry.channel !== channel) return
      const row = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>
      // Drop an over-long name rather than truncating it: the receiving sandbox
      // looks handlers up under the name the widget passed to ctx.room.on(), so
      // a truncated name would match nothing and fail silently on both sides.
      const event = typeof row.event === 'string' ? row.event : ''
      if (!event || event.length > EVENT_NAME_MAX) return
      let body: unknown = row.payload
      try {
        if (body !== undefined && JSON.stringify(body).length > EVENT_PAYLOAD_MAX) return
      } catch { return }
      // Structured-clone through JSON: the payload came from another client.
      try { body = body === undefined ? undefined : JSON.parse(JSON.stringify(body)) } catch { return }
      const from = toMember(row.from)
      for (const c of entry.consumers) {
        try { c.onEvent?.(event, body, from) } catch (err) { console.error('[nexow] widget room onEvent', err) }
      }
    })
    .on('presence', { event: 'sync' }, () => rebuildRoster(entry, channel, gen))
    .on('presence', { event: 'join' }, () => rebuildRoster(entry, channel, gen))
    .on('presence', { event: 'leave' }, () => rebuildRoster(entry, channel, gen))
    .subscribe((status) => {
      // Generation guard: a removed channel's final CLOSED must not tear down
      // or resubscribe the healthy replacement.
      if (gen !== entry.gen || entry.channel !== channel) return
      if (status === 'SUBSCRIBED') {
        entry.attempt = 0
        void resync(entry, supabase)
        maybeTrack(entry)
        // Presence 'sync' normally follows within a tick; releasing the roster
        // waiter here too means a room nobody is tracking still answers
        // members() instead of hanging until the timeout.
        entry.resolveSynced?.()
        return
      }
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        scheduleResub(entry, supabase)
      }
    })
}

function rebuildRoster(entry: RoomEntry, channel: RealtimeChannel, gen: number): void {
  if (gen !== entry.gen || entry.channel !== channel) return
  const seen = new Map<string, WidgetRoomMember>()
  for (const metas of Object.values(channel.presenceState())) {
    for (const meta of metas as unknown[]) {
      const member = toMember(meta)
      if (member) seen.set(member.id, member)
    }
  }
  entry.members.value = [...seen.values()]
  entry.resolveSynced?.()
  deliverMembers(entry)
}

function teardown(entry: RoomEntry, supabase: SupabaseClientT): void {
  entry.gen += 1
  if (entry.resubTimer) {
    clearTimeout(entry.resubTimer)
    entry.resubTimer = null
  }
  entry.unbindWake?.()
  entry.unbindWake = null
  const ch = entry.channel
  entry.channel = null
  if (ch) void supabase.removeChannel(ch)
  registry.delete(entry.lineageId)
}

/**
 * The bridge-facing API. Capture it in setup context (it closes over the
 * Supabase client); acquire()/release() are then safe to call from postMessage
 * handlers outside any component lifecycle.
 */
export function useWidgetRooms() {
  const supabase = useSupabaseClient<Database>()

  function acquire(lineageId: string, consumer: WidgetRoomConsumer): WidgetRoomHandle {
    let entry = registry.get(lineageId)
    if (!entry) {
      entry = {
        lineageId,
        refCount: 0,
        channel: null,
        gen: 0,
        attempt: 0,
        resubTimer: null,
        unbindWake: null,
        consumers: new Set(),
        members: ref([]),
        trackUser: null,
        lastSeenAt: Date.now(),
        seenKeys: new Map(),
        synced: null,
        resolveSynced: null
      }
      entry.synced = new Promise<void>((resolve) => { entry!.resolveSynced = resolve })
      registry.set(lineageId, entry)
    }
    const held = entry
    held.consumers.add(consumer)
    held.refCount += 1
    if (held.refCount === 1) {
      join(held, supabase)
      held.unbindWake = onWake(() => {
        void resync(held, supabase)
        const state = (held.channel as unknown as { state?: string } | null)?.state
        if (state === 'joined' || state === 'joining') return
        // The OS froze the backoff timer — rejoin now.
        if (held.resubTimer) {
          clearTimeout(held.resubTimer)
          held.resubTimer = null
        }
        held.attempt = 0
        rebind(held, supabase)
      })
    } else {
      // A late consumer still needs the roster it missed the sync event for.
      if (held.members.value.length) {
        try { consumer.onMembers?.(held.members.value) } catch {}
      }
    }

    let released = false
    return {
      send(event, payload, from) {
        const ch = held.channel
        if (released || !ch) return false
        // Reject rather than truncate: the receiver dispatches on the exact
        // name the widget registered, so a shortened one silently matches
        // nothing — and the ctx.room contract expects a false, not a lie.
        const name = String(event ?? '')
        if (!name || name.length > EVENT_NAME_MAX) return false
        try {
          if (payload !== undefined && JSON.stringify(payload).length > EVENT_PAYLOAD_MAX) return false
        } catch { return false }
        void ch.send({ type: 'broadcast', event: 'widget', payload: { event: name, payload, from } })
        // `self: false` keeps the server from echoing to this socket, so every
        // OTHER consumer sharing this channel — a second copy of the same
        // widget on the canvas, or its community preview — would never hear a
        // local send. Loop it back to them (but not the sender) so co-located
        // copies see exactly what a remote participant sees.
        if (held.consumers.size > 1) {
          let body: unknown = payload
          try { body = payload === undefined ? undefined : JSON.parse(JSON.stringify(payload)) } catch { return true }
          for (const c of held.consumers) {
            if (c === consumer) continue
            try { c.onEvent?.(name, body, from) } catch (err) { console.error('[nexow] widget room onEvent', err) }
          }
        }
        return true
      },
      members() {
        return held.members.value
      },
      async roster() {
        if (released) return []
        // The first caller acquires the channel in the same tick, so reading
        // the roster ref synchronously would always answer []. Wait (bounded)
        // for the first presence sync instead; a timeout still resolves, since
        // ctx.room.members() must never reject.
        if (held.synced) {
          await Promise.race([
            held.synced,
            new Promise<void>((resolve) => setTimeout(resolve, ROSTER_WAIT_MS))
          ])
        }
        return released ? [] : held.members.value
      },
      track(user) {
        if (released) return
        held.trackUser = user
        maybeTrack(held)
      },
      release() {
        if (released) return
        released = true
        held.consumers.delete(consumer)
        held.refCount -= 1
        if (held.refCount <= 0) teardown(held, supabase)
      }
    }
  }

  return { acquire }
}
