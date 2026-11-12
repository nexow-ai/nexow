// The Community live stream: ONE shared, refcounted subscription to the private
// `community:live` broadcast topic (migration 0197), for every surface that shows
// posts — the panel's Feed / Mosaic / Reels, the post modal, the /community pages.
//
// Why a module singleton with a STABLE topic: the database broadcasts to that exact
// topic name, so every listener must land on the same string — and supabase-js hands
// back an already-subscribed channel for a duplicate topic (adding `.on()` to it
// throws). So there is one channel, a registry of listeners, and a generation guard
// against a removed channel's late CLOSED (the useWidgetAppChannels recipe).
//
// Modes:
//  - 'off'        nobody is watching (or SSR)
//  - 'checking'   asking the database whether the live stream exists and is on
//  - 'connecting' joining / rejoining with capped backoff
//  - 'live'       joined; counts + bursts arrive as broadcasts
//  - 'legacy'     the migration isn't applied, the off-switch is on, or the join
//                 failed three times running — consumers keep their postgres_changes
//                 listeners and the UI simply has no remote bursts. Re-checked on wake.
//
// No presence here on purpose: global presence costs grow with the square of the
// viewer count and share a project-wide Realtime budget with DMs, collab and widget
// apps. "Active now" is derived from the activity itself (`recent`).

import type { RealtimeChannel } from '@supabase/supabase-js'
import { computed, readonly, shallowReadonly, shallowRef } from 'vue'
import type { Database } from '~/types/database.types'
import { onWake } from '~/sync/wake'
import { isBlockedProfile, useBlockedProfiles } from '~/composables/community/useBlockedProfiles'
import {
  LIVE_EVENT,
  LIVE_TOPIC,
  NARRATED_TYPES,
  parseLiveEvent,
  pushRecent,
  type LiveEvent
} from '~/utils/community/liveActivity'

export type CommunityLiveMode = 'off' | 'checking' | 'connecting' | 'live' | 'legacy'

export type LiveListener = (event: LiveEvent) => void
/** A LOCAL flourish — the viewer's own tap — fanned out to every surface showing
 *  the post (the card and the open modal both burst). Never sent anywhere. */
export type BurstListener = (burst: LocalBurst) => void

export interface LocalBurst {
  postId: string
  kind: 'like' | 'react'
  emoji: string
  /** Where it plays: the action bar (default) or the middle of the post (a
   *  double-tap on the media). */
  at?: 'bar' | 'center'
}

type SupabaseClientT = ReturnType<typeof useSupabaseClient<Database>>

const RESUB_DELAYS_MS = [2_000, 5_000, 15_000, 30_000]
const MAX_FAILURES = 3
const RELEASE_GRACE_MS = 60_000
const CONFIG_TTL_MS = 5 * 60_000
const RECENT_CAP = 20

const mode = shallowRef<CommunityLiveMode>('off')
/** Narrated activity, newest first (likes, reactions, comments, new posts). */
const recent = shallowRef<LiveEvent[]>([])
/** Whether the 0197 schema exists (null until the first config check). */
const schemaReady = shallowRef<boolean | null>(null)

const listeners = new Map<string, Set<LiveListener>>()
const burstListeners = new Map<string, Set<BurstListener>>()
const joinedListeners = new Set<() => void>()

const state = {
  client: null as SupabaseClientT | null,
  refCount: 0,
  rt: null as RealtimeChannel | null,
  gen: 0,
  attempt: 0,
  failures: 0,
  everJoined: false,
  resubTimer: null as ReturnType<typeof setTimeout> | null,
  releaseTimer: null as ReturnType<typeof setTimeout> | null,
  unbindWake: null as (() => void) | null,
  config: null as { enabled: boolean, at: number } | null,
  configPromise: null as Promise<boolean> | null
}

function addListener<T>(map: Map<string, Set<T>>, key: string, fn: T): () => void {
  let set = map.get(key)
  if (!set) {
    set = new Set()
    map.set(key, set)
  }
  set.add(fn)
  return () => {
    const current = map.get(key)
    if (!current) return
    current.delete(fn)
    if (!current.size) map.delete(key)
  }
}

function dispatch(event: LiveEvent): void {
  for (const key of [event.postId, '*']) {
    const set = listeners.get(key)
    if (!set) continue
    for (const fn of [...set]) {
      try {
        fn(event)
      } catch (err) {
        console.error('[nexow] community live listener', err)
      }
    }
  }
}

/** One broadcast, from the socket or the test seam, through the same rules. */
function receive(payload: unknown): void {
  const event = parseLiveEvent(payload)
  if (!event) return
  // Someone the viewer blocked: their counts are still real, their face isn't shown.
  if (isBlockedProfile(event.actorId)) event.muted = true
  else if (NARRATED_TYPES.has(event.type)) recent.value = pushRecent(recent.value, event, RECENT_CAP)
  dispatch(event)
}

function notifyJoined(): void {
  for (const fn of [...joinedListeners]) {
    try {
      fn()
    } catch (err) {
      console.error('[nexow] community live onJoined', err)
    }
  }
}

async function checkConfig(client: SupabaseClientT, force = false): Promise<boolean> {
  const cached = state.config
  if (!force && cached && Date.now() - cached.at < CONFIG_TTL_MS) return cached.enabled
  if (state.configPromise) return state.configPromise
  state.configPromise = (async () => {
    try {
      const { data, error } = await client.rpc('community_live_config')
      if (error) {
        // PGRST202 (function missing) = the migration isn't applied yet.
        schemaReady.value = false
        state.config = { enabled: false, at: Date.now() }
        return false
      }
      schemaReady.value = true
      const enabled = !!(data && typeof data === 'object' && (data as Record<string, unknown>).enabled === true)
      state.config = { enabled, at: Date.now() }
      return enabled
    } catch {
      state.config = { enabled: false, at: Date.now() }
      return false
    } finally {
      state.configPromise = null
    }
  })()
  return state.configPromise
}

function clearResub(): void {
  if (state.resubTimer) {
    clearTimeout(state.resubTimer)
    state.resubTimer = null
  }
}

function dropChannel(): void {
  // Detach BEFORE removeChannel: realtime-js delivers a final CLOSED to the removed
  // channel's own callback, and the generation guard must already see a new gen.
  state.gen += 1
  const old = state.rt
  state.rt = null
  if (old && state.client) void state.client.removeChannel(old)
}

function scheduleResub(): void {
  if (state.resubTimer || state.refCount <= 0) return
  if (state.failures >= MAX_FAILURES) {
    // Give up until the next wake; consumers fall back to postgres_changes.
    mode.value = 'legacy'
    return
  }
  mode.value = 'connecting'
  const delay = RESUB_DELAYS_MS[Math.min(state.attempt, RESUB_DELAYS_MS.length - 1)] ?? 30_000
  state.attempt += 1
  state.resubTimer = setTimeout(() => {
    state.resubTimer = null
    join()
  }, delay)
}

function join(): void {
  const client = state.client
  if (!client || state.refCount <= 0) return
  dropChannel()
  const gen = state.gen
  mode.value = 'connecting'
  const rt = client.channel(LIVE_TOPIC, {
    config: { private: true, broadcast: { self: false, ack: false } }
  })
  state.rt = rt
  rt
    .on('broadcast', { event: LIVE_EVENT }, (msg) => {
      if (gen !== state.gen || state.rt !== rt) return
      const m = (msg && typeof msg === 'object' ? msg : {}) as Record<string, unknown>
      receive(m.payload)
    })
    .subscribe((status) => {
      if (gen !== state.gen || state.rt !== rt) return
      if (status === 'SUBSCRIBED') {
        state.attempt = 0
        state.failures = 0
        mode.value = 'live'
        // A REjoin left a gap where broadcasts were missed: let consumers reconcile.
        if (state.everJoined) notifyJoined()
        state.everJoined = true
        return
      }
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        state.failures += 1
        scheduleResub()
      }
    })
}

async function start(): Promise<void> {
  const client = state.client
  if (!client || !import.meta.client) return
  mode.value = 'checking'
  const enabled = await checkConfig(client)
  if (state.refCount <= 0) return
  if (!enabled) {
    mode.value = 'legacy'
    return
  }
  join()
}

function teardown(): void {
  clearResub()
  dropChannel()
  state.unbindWake?.()
  state.unbindWake = null
  state.attempt = 0
  state.failures = 0
  state.everJoined = false
  mode.value = 'off'
}

function bindWake(): void {
  if (state.unbindWake) return
  state.unbindWake = onWake(async () => {
    if (state.refCount <= 0 || !state.client) return
    const status = (state.rt as unknown as { state?: string } | null)?.state
    if (mode.value === 'live' && (status === 'joined' || status === 'joining')) return
    clearResub()
    state.attempt = 0
    state.failures = 0
    // The legacy decision may be stale (migration applied, switch flipped back on).
    const enabled = await checkConfig(state.client, mode.value === 'legacy')
    if (state.refCount <= 0) return
    if (enabled) join()
    else mode.value = 'legacy'
    // Whatever happened while asleep, counts may have moved without us.
    notifyJoined()
  })
}

/**
 * Capture in setup context (it closes over the Supabase client). `acquire()` while
 * a Community surface is VISIBLE and call the returned release when it hides — the
 * channel stays up for a minute after the last release, so flipping tabs or closing
 * and reopening the panel doesn't churn the socket.
 */
export function useCommunityLive() {
  const client = useSupabaseClient<Database>()
  const blocks = useBlockedProfiles()

  function acquire(): () => void {
    if (!import.meta.client) return () => {}
    state.client = state.client ?? client
    // Cheap after the first call (once per account): who to leave out of bursts.
    void blocks.ensureLoaded()
    if (state.releaseTimer) {
      clearTimeout(state.releaseTimer)
      state.releaseTimer = null
    }
    state.refCount += 1
    if (state.refCount === 1 && (mode.value === 'off' || !state.rt)) {
      bindWake()
      if (mode.value === 'off') void start()
    }
    let released = false
    return () => {
      if (released) return
      released = true
      state.refCount = Math.max(0, state.refCount - 1)
      if (state.refCount > 0 || state.releaseTimer) return
      state.releaseTimer = setTimeout(() => {
        state.releaseTimer = null
        if (state.refCount === 0) teardown()
      }, RELEASE_GRACE_MS)
    }
  }

  /** Listen to one post's events, or every event with '*'. Returns the unsubscribe. */
  function onActivity(postId: string, fn: LiveListener): () => void {
    return addListener(listeners, postId, fn)
  }

  /** Listen for the viewer's own taps on a post (see LocalBurst). */
  function onBurst(postId: string, fn: BurstListener): () => void {
    return addListener(burstListeners, postId, fn)
  }

  function burst(postId: string, kind: LocalBurst['kind'], emoji: string, at: LocalBurst['at'] = 'bar'): void {
    const set = burstListeners.get(postId)
    if (!set) return
    for (const fn of [...set]) {
      try {
        fn({ postId, kind, emoji, at })
      } catch (err) {
        console.error('[nexow] community burst listener', err)
      }
    }
  }

  /** Called after a REjoin or a wake — broadcasts may have been missed. */
  function onReconnect(fn: () => void): () => void {
    joinedListeners.add(fn)
    return () => joinedListeners.delete(fn)
  }

  /** Ask (once per session, cached) whether the 0197 schema exists. */
  async function ensureSchemaChecked(): Promise<boolean> {
    if (schemaReady.value !== null) return schemaReady.value
    state.client = state.client ?? client
    await checkConfig(state.client)
    return schemaReady.value === true
  }

  return {
    mode: readonly(mode),
    isLive: computed(() => mode.value === 'live'),
    schemaReady: readonly(schemaReady),
    recent: shallowReadonly(recent),
    acquire,
    onActivity,
    onBurst,
    burst,
    onReconnect,
    ensureSchemaChecked
  }
}

export type CommunityLive = ReturnType<typeof useCommunityLive>

/** Test seam: forget every module-level piece of state. */
export function __resetCommunityLiveForTests(): void {
  if (state.releaseTimer) clearTimeout(state.releaseTimer)
  clearResub()
  state.unbindWake?.()
  state.client = null
  state.refCount = 0
  state.rt = null
  state.gen = 0
  state.attempt = 0
  state.failures = 0
  state.everJoined = false
  state.releaseTimer = null
  state.unbindWake = null
  state.config = null
  state.configPromise = null
  mode.value = 'off'
  recent.value = []
  schemaReady.value = null
  listeners.clear()
  burstListeners.clear()
  joinedListeners.clear()
}

/** Test seam: feed a raw broadcast payload through the same path a message takes. */
export function __injectLivePayloadForTests(payload: unknown): void {
  receive(payload)
}
