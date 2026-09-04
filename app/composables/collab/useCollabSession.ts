// The socket half of a live screen: who is here, and where their pointer is.
//
// One channel per session, `screen-collab:<id>`, carrying two signals:
//
//   presence   the roster. Survives losing sight of the screen — you stay in the
//              tab's avatar stack, dimmed, when you switch to another workspace.
//   broadcast  cursors, throttled to 40ms. Stops the moment the screen isn't
//              visible. That asymmetry is the whole cost model: off-screen
//              screens stay MOUNTED in this app, so without it every screen in
//              every workspace would be streaming pointers at each other.
//
// PRIVATE CHANNEL (`private: true`). This carries real people's names, avatars
// and live pointer positions inside a mutual-follow graph, and a public
// broadcast topic has no server-side access control at all — anyone with the
// anon key who learned a session id could join and harvest the roster
// invisibly, because listening doesn't put you in presence. Authorization is the
// `realtime.messages` RLS policy in migration 0129. The receive-side caps below
// stay anyway: a compromised member is still a member.
//
// Registry shape: one ref-counted entry per session (useWidgetRooms), because
// the tab strip wants every live session's roster at once while the canvas wants
// one session's cursors, and a second `.channel(sameTopic)` racing `.on()` would
// throw. Resilience is the app-wide kit — STABLE topic (so resubscribing lands
// in the same room, which is why liveChannel.ts is unusable here), generation
// guard, capped-backoff resubscribe, onWake force-rejoin.

import type { RealtimeChannel } from '@supabase/supabase-js'
import { computed, onScopeDispose, ref, shallowRef, toValue, watch, type MaybeRefOrGetter, type Ref } from 'vue'
import {
  presenceState,
  sortPresence,
  toPresence,
  type CollabPresence,
  type CollabPresenceState,
  type CollabRole
} from '~/collab/presence'
import { clamp01, type LiveCursor } from '~/utils/liveCursor'
import { onWake } from '~/sync/wake'
import type { Database } from '~/types/database.types'

/** A remote pointer plus the arrival time the stale sweep reads. */
export interface CollabCursor extends LiveCursor {
  updatedAt: number
}

/** Broadcast caps. Defense in depth on an authorized channel: reject, never
 *  truncate — a half-parsed payload is worse than a dropped one. */
const EVENT_PAYLOAD_MAX = 4096
/** Cursor cadence. Fast enough to feel like the other person's hand, slow
 *  enough that ten people don't saturate the socket. */
const CURSOR_THROTTLE_MS = 40
/** Event names are bounded so a peer cannot flood the switch below with noise. */
const EVENT_NAME_MAX = 32
/** A pointer nobody has moved for this long is gone, not still. */
const CURSOR_STALE_MS = 8_000
const CURSOR_SWEEP_MS = 2_000
/** The app-wide resubscribe ladder. */
const RESUB_DELAYS_MS = [2_000, 5_000, 15_000, 30_000]

type SupabaseClientT = ReturnType<typeof useSupabaseClient<Database>>

interface Entry {
  sessionId: string
  refCount: number
  channel: RealtimeChannel | null
  gen: number
  attempt: number
  resubTimer: ReturnType<typeof setTimeout> | null
  sweepTimer: ReturnType<typeof setInterval> | null
  unbindWake: (() => void) | null
  connected: Ref<boolean>
  people: Ref<CollabPresence[]>
  cursors: Ref<Map<string, CollabCursor>>
  /** What we publish about ourselves. Kept here rather than in the composable so
   *  every consumer of one session agrees, and a re-track after a reconnect
   *  carries the latest values. */
  self: {
    id: string
    username: string | null
    name: string
    avatar: string | null
    role: CollabRole
    here: boolean
    actedAt: number
    seenAt: number
  } | null
  pendingCursor: { x: number; y: number } | null
  cursorTimer: ReturnType<typeof setTimeout> | null
  /** Consumers of the generic ephemeral event channel (`ask`, and whatever the
   *  canvas grows next). Kept per-entry so two consumers of one session both
   *  hear everything. */
  listeners: Set<(event: string, payload: Record<string, unknown>, from: CollabPresence | null) => void>
}

const registry = new Map<string, Entry>()

/**
 * Roster SIZE per session — deliberately separate from the rosters themselves.
 *
 * The screen-tab strip re-measures every tab whenever the avatar stack could
 * change width, and stack width is a function of the count alone. Watching the
 * rosters would put a full `getBoundingClientRect()` sweep behind every peer's
 * mouse movement; watching this puts it behind joins and leaves only.
 */
const rosterSizes = ref<Record<string, number>>({})

/** Live collaborator counts by session id, for the tab strip's measurement. */
export function collabRosterSizes(): Ref<Record<string, number>> {
  return rosterSizes
}

function rebuildPresence(entry: Entry, channel: RealtimeChannel): void {
  const next: CollabPresence[] = []
  const state = channel.presenceState<Record<string, unknown>>()
  for (const list of Object.values(state)) {
    for (const raw of Array.isArray(list) ? list : [list]) {
      const person = toPresence(raw as Record<string, unknown>)
      if (person) next.push(person)
    }
  }
  entry.people.value = sortPresence(next)
  if (rosterSizes.value[entry.sessionId] !== next.length) {
    rosterSizes.value = { ...rosterSizes.value, [entry.sessionId]: next.length }
  }
}

function dropCursor(entry: Entry, id: string): void {
  if (!entry.cursors.value.has(id)) return
  const next = new Map(entry.cursors.value)
  next.delete(id)
  entry.cursors.value = next
}

function applyCursor(entry: Entry, payload: unknown, selfId: string | null): void {
  if (!payload || typeof payload !== 'object') return
  // Cheap size guard before anything is trusted. JSON.stringify on a hostile
  // object is bounded by the socket frame, so this is a sanity check, not a
  // parser.
  const raw = payload as Record<string, unknown>
  const id = typeof raw.u === 'string' ? raw.u : ''
  if (!id || id === selfId) return
  if (typeof raw.x !== 'number' || typeof raw.y !== 'number') return

  // Identity comes from PRESENCE, not from the cursor frame: name, avatar and
  // colour are ~90% of the bytes and they don't change 25 times a second. A
  // pointer from someone not in the roster is simply not drawn.
  const person = entry.people.value.find((p) => p.id === id)
  if (!person) return

  const next = new Map(entry.cursors.value)
  next.set(id, {
    id,
    name: person.name,
    avatar: person.avatar,
    color: person.color,
    x: clamp01(raw.x),
    y: clamp01(raw.y),
    ...(person.role === 'viewer' ? { glyph: 'eye' as const } : {}),
    updatedAt: Date.now()
  })
  entry.cursors.value = next
}

function trackSelf(entry: Entry): void {
  if (!entry.channel || !entry.self) return
  void entry.channel.track({
    id: entry.self.id,
    username: entry.self.username,
    name: entry.self.name,
    avatar: entry.self.avatar,
    role: entry.self.role,
    here: entry.self.here,
    actedAt: entry.self.actedAt,
    seenAt: entry.self.seenAt
  })
}

function teardown(entry: Entry, client: SupabaseClientT): void {
  entry.gen++
  if (entry.resubTimer) clearTimeout(entry.resubTimer)
  if (entry.sweepTimer) clearInterval(entry.sweepTimer)
  if (entry.cursorTimer) clearTimeout(entry.cursorTimer)
  entry.resubTimer = null
  entry.sweepTimer = null
  entry.cursorTimer = null
  entry.unbindWake?.()
  entry.unbindWake = null
  if (entry.channel) void client.removeChannel(entry.channel)
  entry.channel = null
  entry.connected.value = false
  entry.people.value = []
  entry.cursors.value = new Map()
  const { [entry.sessionId]: _gone, ...rest } = rosterSizes.value
  rosterSizes.value = rest
}

function subscribe(entry: Entry, client: SupabaseClientT): void {
  const gen = ++entry.gen
  // STABLE topic — every participant must land in the same room, which is why
  // liveChannel.ts (which appends a per-subscribe seq) cannot be used here.
  const channel = client.channel(`screen-collab:${entry.sessionId}`, {
    config: {
      private: true,
      broadcast: { self: false, ack: false },
      presence: { key: entry.self?.id ?? entry.sessionId }
    }
  })
  entry.channel = channel

  channel
    .on('broadcast', { event: 'cur' }, ({ payload }) => {
      if (gen !== entry.gen || entry.channel !== channel) return
      if (JSON.stringify(payload ?? null).length > EVENT_PAYLOAD_MAX) return
      applyCursor(entry, payload, entry.self?.id ?? null)
    })
    .on('broadcast', { event: 'evt' }, ({ payload }) => {
      if (gen !== entry.gen || entry.channel !== channel) return
      if (JSON.stringify(payload ?? null).length > EVENT_PAYLOAD_MAX) return
      const raw = (payload ?? {}) as Record<string, unknown>
      const name = typeof raw.e === 'string' ? raw.e.slice(0, EVENT_NAME_MAX) : ''
      const from = entry.people.value.find((p) => p.id === raw.u) ?? null
      // An event from someone not on the roster has no sender to name and no
      // standing to act on — presence is the only identity this channel has.
      if (!name || !from) return
      const body = (raw.p && typeof raw.p === 'object' ? raw.p : {}) as Record<string, unknown>
      for (const fn of entry.listeners) {
        try { fn(name, body, from) } catch (err) { console.error('[nexow] collab event', err) }
      }
    })
    .on('presence', { event: 'sync' }, () => {
      if (gen !== entry.gen || entry.channel !== channel) return
      rebuildPresence(entry, channel)
    })
    .on('presence', { event: 'join' }, () => {
      if (gen !== entry.gen || entry.channel !== channel) return
      rebuildPresence(entry, channel)
    })
    .on('presence', { event: 'leave' }, ({ leftPresences }) => {
      if (gen !== entry.gen || entry.channel !== channel) return
      for (const row of (leftPresences ?? []) as { id?: string }[]) {
        if (row.id) dropCursor(entry, row.id)
      }
      rebuildPresence(entry, channel)
    })
    .subscribe((status) => {
      if (gen !== entry.gen || entry.channel !== channel) return
      if (status === 'SUBSCRIBED') {
        entry.attempt = 0
        entry.connected.value = true
        trackSelf(entry)
        rebuildPresence(entry, channel)
        return
      }
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        entry.connected.value = false
        scheduleResubscribe(entry, client)
      }
    })

  if (!entry.sweepTimer) {
    entry.sweepTimer = setInterval(() => {
      const cutoff = Date.now() - CURSOR_STALE_MS
      let changed = false
      const next = new Map(entry.cursors.value)
      for (const [id, cursor] of next) {
        if (cursor.updatedAt < cutoff) {
          next.delete(id)
          changed = true
        }
      }
      if (changed) entry.cursors.value = next
    }, CURSOR_SWEEP_MS)
  }

  if (!entry.unbindWake) {
    entry.unbindWake = onWake(() => {
      // The backoff timer itself may have been frozen while the tab slept, so a
      // wake never waits for it — but a channel that survived is left alone.
      const state = (entry.channel as unknown as { state?: string } | null)?.state
      if (state === 'joined' || state === 'joining') {
        trackSelf(entry)
        return
      }
      subscribe(entry, client)
    })
  }
}

function scheduleResubscribe(entry: Entry, client: SupabaseClientT): void {
  if (entry.resubTimer) return
  const delay = RESUB_DELAYS_MS[Math.min(entry.attempt, RESUB_DELAYS_MS.length - 1)]!
  entry.attempt++
  entry.resubTimer = setTimeout(() => {
    entry.resubTimer = null
    if (!entry.refCount) return
    const stale = entry.channel
    if (stale) void client.removeChannel(stale)
    entry.channel = null
    subscribe(entry, client)
  }, delay)
}

function acquire(sessionId: string): Entry {
  const existing = registry.get(sessionId)
  if (existing) {
    existing.refCount++
    return existing
  }
  const entry: Entry = {
    sessionId,
    refCount: 1,
    channel: null,
    gen: 0,
    attempt: 0,
    resubTimer: null,
    sweepTimer: null,
    unbindWake: null,
    connected: ref(false),
    people: ref([]),
    cursors: ref(new Map()),
    self: null,
    pendingCursor: null,
    cursorTimer: null,
    listeners: new Set()
  }
  registry.set(sessionId, entry)
  return entry
}

/**
 * Join one live session's channel.
 *
 * `enabled` gates the CURSOR wire only — presence keeps running so the person
 * stays in the roster while looking elsewhere. Pass the canvas's own
 * `screenVisible`, never a constant: off-screen screens stay mounted.
 */
export function useCollabSession(
  sessionId: MaybeRefOrGetter<string | null>,
  options: { enabled?: MaybeRefOrGetter<boolean>; role?: MaybeRefOrGetter<CollabRole> } = {}
) {
  const client = useSupabaseClient<Database>()
  const auth = useAuth()

  // shallowRef, NOT ref: a deep ref would run UnwrapRef over the whole Entry,
  // which unwraps its inner Refs (so `entry.people.value` stops type-checking)
  // and rewrites the RealtimeChannel's structural type. The entry is a mutable
  // record we hold a pointer to, not reactive state.
  const active = shallowRef<Entry | null>(null)
  const now = ref(Date.now())
  let clock: ReturnType<typeof setInterval> | null = null

  const people = computed(() => active.value?.people.value ?? [])
  const connected = computed(() => active.value?.connected.value ?? false)
  const cursors = computed<CollabCursor[]>(() => [...(active.value?.cursors.value.values() ?? [])])

  /** The roster with each person's state resolved as of the shared clock, so
   *  "editing" decays without every consumer running its own timer. */
  const roster = computed(() =>
    people.value.map((person) => ({
      person,
      state: presenceState(person, now.value) as CollabPresenceState
    }))
  )

  function selfPayload(): Entry['self'] {
    const uid = auth.userId.value
    if (!uid) return null
    const profile = auth.profile.value
    return {
      id: uid,
      username: profile?.username ?? null,
      name: profile?.display_name || profile?.username || 'Someone',
      avatar: profile?.avatar_url ?? null,
      role: (toValue(options.role) as CollabRole) ?? 'editor',
      here: toValue(options.enabled) !== false,
      actedAt: 0,
      seenAt: 0
    }
  }

  function detach(): void {
    const entry = active.value
    active.value = null
    if (!entry) return
    entry.refCount = Math.max(0, entry.refCount - 1)
    if (entry.refCount === 0) {
      teardown(entry, client)
      registry.delete(entry.sessionId)
    }
  }

  function attach(id: string): void {
    const entry = acquire(id)
    active.value = entry
    const self = selfPayload()
    if (self) {
      // Preserve activity timestamps across a second consumer joining, so
      // opening the invite modal doesn't reset your own "editing" state.
      entry.self = entry.self ? { ...self, actedAt: entry.self.actedAt, seenAt: entry.self.seenAt } : self
    }
    if (!entry.channel) subscribe(entry, client)
    else trackSelf(entry)
  }

  watch(
    () => toValue(sessionId),
    (id) => {
      if (active.value?.sessionId === id) return
      detach()
      if (id && auth.userId.value) attach(id)
    },
    { immediate: true }
  )

  // Visibility flips only what we PUBLISH: presence carries `here: false` (your
  // avatar dims in the tab), the cursor wire goes quiet, and the pointers you
  // were shown are dropped so returning doesn't reveal an 8-second-old ghost.
  watch(
    () => toValue(options.enabled) !== false,
    (isVisible) => {
      const entry = active.value
      if (!entry?.self) return
      entry.self.here = isVisible
      if (!isVisible) {
        entry.cursors.value = new Map()
        if (entry.cursorTimer) {
          clearTimeout(entry.cursorTimer)
          entry.cursorTimer = null
        }
        entry.pendingCursor = null
      }
      trackSelf(entry)
    }
  )

  // Identity can land after the channel does (profile hydration is a separate
  // round trip), and a roster full of "Someone" is worse than a late one.
  watch(
    () => [auth.userId.value, auth.profile.value?.display_name, auth.profile.value?.avatar_url] as const,
    () => {
      const entry = active.value
      if (!entry) return
      const self = selfPayload()
      if (!self) return
      entry.self = { ...self, here: entry.self?.here ?? true, actedAt: entry.self?.actedAt ?? 0, seenAt: entry.self?.seenAt ?? 0 }
      trackSelf(entry)
    }
  )

  function flushCursor(): void {
    const entry = active.value
    if (!entry?.channel || !entry.pendingCursor || !entry.self) return
    void entry.channel.send({
      type: 'broadcast',
      event: 'cur',
      payload: { u: entry.self.id, x: entry.pendingCursor.x, y: entry.pendingCursor.y }
    })
    entry.pendingCursor = null
    entry.cursorTimer = null
  }

  /** Publish our pointer, in canvas fractions. Trailing-throttled: the LAST
   *  position in the window wins, which is the one that is still true. */
  function sendCursor(x: number, y: number): void {
    const entry = active.value
    if (!entry?.channel || !entry.self?.here) return
    entry.pendingCursor = { x: clamp01(x), y: clamp01(y) }
    entry.self.seenAt = Date.now()
    if (entry.cursorTimer) return
    entry.cursorTimer = setTimeout(flushCursor, CURSOR_THROTTLE_MS)
  }

  /** Mark ourselves as having just changed the canvas, which is what turns our
   *  chip green for everyone else. Re-tracked, not broadcast — it is roster
   *  state, and presence is already the roster. */
  let lastActed = 0
  function markActive(): void {
    const entry = active.value
    if (!entry?.self) return
    const at = Date.now()
    // Re-tracking on every drag frame would put a presence write behind every
    // pointer move; once a second is enough for a four-second window.
    if (at - lastActed < 1_000) return
    lastActed = at
    entry.self.actedAt = at
    entry.self.seenAt = at
    trackSelf(entry)
  }

  // The clock exists only to age presence out (`presenceState(person, now.value)`),
  // so it runs only while this screen actually HAS a session. DashboardCanvas calls
  // this composable at top level, and every workspace's every screen is mounted at
  // once — so an unconditional 1 Hz timer here was one wakeup per second per screen
  // per workspace, for an account with no collaboration anywhere.
  if (import.meta.client) {
    watch(
      () => !!toValue(sessionId),
      (live) => {
        if (clock) { clearInterval(clock); clock = undefined }
        if (!live) return
        now.value = Date.now()
        clock = setInterval(() => { now.value = Date.now() }, 1_000)
      },
      { immediate: true }
    )
  }

  onScopeDispose(() => {
    if (clock) clearInterval(clock)
    detach()
  })

  /** Fire an ephemeral, named event to everyone else in the session. */
  function sendEvent(event: string, payload: Record<string, unknown> = {}): void {
    const entry = active.value
    if (!entry?.channel || !entry.self) return
    void entry.channel.send({
      type: 'broadcast',
      event: 'evt',
      payload: { u: entry.self.id, e: event.slice(0, EVENT_NAME_MAX), p: payload }
    })
  }

  /** Listen for those events. Unbound automatically with the calling scope. */
  function onEvent(
    fn: (event: string, payload: Record<string, unknown>, from: CollabPresence) => void
  ): void {
    const wrapped = (event: string, payload: Record<string, unknown>, from: CollabPresence | null) => {
      if (from) fn(event, payload, from)
    }
    const entry = active.value
    entry?.listeners.add(wrapped)
    onScopeDispose(() => {
      active.value?.listeners.delete(wrapped)
    })
  }

  return { connected, people, roster, cursors, sendCursor, markActive, sendEvent, onEvent }
}

/** Test/teardown hook: drop every channel. Exported because the registry is
 *  module state and a leaked channel across tests looks like a race. */
export function __resetCollabSessions(): void {
  registry.clear()
  rosterSizes.value = {}
}
