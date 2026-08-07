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
  /** The current presence roster. */
  members: () => WidgetRoomMember[]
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
  if (!change.deleted && change.updatedAt > entry.lastSeenAt) entry.lastSeenAt = change.updatedAt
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
 *  consumers as ordinary changes. Deletions cannot be recovered this way (no
 *  tombstones) — the codegen contract tells widgets to re-list in onResume. */
async function resync(entry: RoomEntry, supabase: SupabaseClientT): Promise<void> {
  try {
    const since = new Date(Math.max(0, entry.lastSeenAt - RESYNC_SKEW_MS)).toISOString()
    const { data } = await supabase
      .from('widget_room_items')
      .select('key, value, author_id, updated_at')
      .eq('lineage_id', entry.lineageId)
      .gt('updated_at', since)
      .order('updated_at', { ascending: true })
      .limit(200)
    for (const row of data ?? []) {
      const change = toChange(row as unknown as Record<string, unknown>, false)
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
      const deleted = payload.eventType === 'DELETE'
      const row = (deleted ? payload.old : payload.new) as Record<string, unknown>
      const change = row ? toChange(row, deleted) : null
      if (!change) return
      // Payloads are advisory (they truncate at the record cap): a row that
      // arrives without its value is re-read before delivery.
      if (!deleted && (change.value === null || change.value === undefined) && change.key) {
        void supabase
          .from('widget_room_items')
          .select('key, value, author_id, updated_at')
          .eq('lineage_id', entry.lineageId)
          .eq('key', change.key)
          .maybeSingle()
          .then(({ data }) => {
            if (gen !== entry.gen) return
            const fresh = data ? toChange(data as unknown as Record<string, unknown>, false) : null
            deliverChange(entry, fresh ?? change)
          })
        return
      }
      deliverChange(entry, change)
    })
    .on('broadcast', { event: 'widget' }, ({ payload }) => {
      if (gen !== entry.gen || entry.channel !== channel) return
      const row = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>
      const event = typeof row.event === 'string' ? row.event.slice(0, EVENT_NAME_MAX) : ''
      if (!event) return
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
        lastSeenAt: Date.now()
      }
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
        const name = String(event ?? '').slice(0, EVENT_NAME_MAX)
        if (!name) return false
        try {
          if (payload !== undefined && JSON.stringify(payload).length > EVENT_PAYLOAD_MAX) return false
        } catch { return false }
        void ch.send({ type: 'broadcast', event: 'widget', payload: { event: name, payload, from } })
        return true
      },
      members() {
        return held.members.value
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
