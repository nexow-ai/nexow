// The realtime side of an APP widget's channels (ctx.realtime.subscribe in
// app/widgets/sandbox.ts): one Supabase broadcast channel per
// (deployment, channel) pair, on the PRIVATE topic
//
//     widget-app:<deploymentId>:<channel>
//
// Private topics are RLS-gated on realtime.messages (the 0129 pattern), which is
// the delivery boundary: a `members`-only channel refuses the socket of a
// non-member server-side; nothing here decides who may listen. One topic PER
// CHANNEL rather than one per deployment, because a public channel and a
// members-only channel must not share a socket (a listener admitted to the
// first would hear the second).
//
// Broadcast and presence. No postgres_changes — the collections are read back
// with ctx.db.query, and docs tell a widget to re-read in ctx.onResume because
// realtime never replays. The backend publishes through
// ctx.realtime.publish(channel, event, payload) (the prelude / Nitro, with the
// service role), and a member's frontend through the same name on a channel
// declared `publish: 'members'` (handle.send below, on this socket), so the
// broadcast payload reaching us is the ENVELOPE
//
//     { payload, from: <user id | null>, at: <epoch ms> }
//
// A bare payload (no envelope — a hand-rolled publisher) is accepted too and
// delivered with from=null and at=now, so the sandbox contract holds either way.
// A member's `from` is the sender's own claim (the room precedent): nothing
// server-side stamps it, so anything that must be trusted goes through a backend
// route that checks ctx.auth and publishes itself.
//
// Presence (ctx.realtime.presence) is who is here NOW, not who belongs — that is
// widget_app_members. Listeners are bound on every channel (realtime-js refuses
// a presence binding after subscribe(), and presence is enabled at join only when
// one exists); tracking is a per-handle CLAIM, so two copies of the app on one
// canvas present the viewer once and the socket untracks only when the last
// claim goes. The insert policy that admits a member's track is the publish one,
// so the bridge only claims on `publish: 'members'` channels.
//
// Registry shape: a shared, ref-counted entry per key (useWidgetRooms — two
// copies of the same app on the canvas share one socket; a second
// `.channel(sameTopic)` racing `.on()` would throw). Resilience: STABLE topic +
// generation guard + capped-backoff resubscribe + onWake force-rejoin.

import type { RealtimeChannel } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import type { WidgetAppPresenceMember } from '~/widgets/sandbox'
import { onWake } from '~/sync/wake'

export interface WidgetAppChannelConsumer {
  onEvent: (event: string, payload: unknown, from: string | null, at: number) => void
  /** The presence roster, on every sync/join/leave — and at once on acquire
   *  when the channel already knows one. */
  onMembers?: (members: WidgetAppPresenceMember[]) => void
  /** The socket joined (true) or lost the topic, RLS refusal included (false). */
  onJoined?: (joined: boolean) => void
}

export interface WidgetAppChannelHandle {
  /** Broadcast `payload` as `from` (the caller validated the caps). Waits
   *  briefly for the socket to join; false when it never does or the handle
   *  is released. Also delivered to the OTHER consumers of this socket, since
   *  the server does not echo to the sender. */
  send: (event: string, payload: unknown, from: string) => Promise<boolean>
  /** Present `user` on this channel's roster. Idempotent per handle. */
  track: (user: WidgetAppPresenceMember) => void
  /** Withdraw this handle's presence claim; the socket untracks when no
   *  handle still claims it. */
  untrack: () => void
  /** The roster as last known. */
  members: () => WidgetAppPresenceMember[]
  release: () => void
}

/** Receive-side caps — the same as rooms. A private topic is RLS-gated, but a
 *  member is still a stranger to the viewer, and the sandbox dispatches on the
 *  exact event name, so an over-long one is dropped rather than truncated. */
const EVENT_NAME_MAX = 64
const EVENT_PAYLOAD_MAX = 8192
/** Resubscribe backoff, the app-wide ladder. */
const RESUB_DELAYS_MS = [2_000, 5_000, 15_000, 30_000]
/** How long a send waits for a joining socket before answering false. */
const SEND_JOIN_WAIT_MS = 5_000

type SupabaseClientT = ReturnType<typeof useSupabaseClient<Database>>

interface ChannelEntry {
  key: string
  deploymentId: string
  channel: string
  refCount: number
  rt: RealtimeChannel | null
  gen: number
  attempt: number
  resubTimer: ReturnType<typeof setTimeout> | null
  unbindWake: (() => void) | null
  consumers: Set<WidgetAppChannelConsumer>
  /** The roster, rebuilt from presenceState() on every presence event. */
  members: WidgetAppPresenceMember[]
  /** Presence claims by handle; the socket tracks the newest claim's user
   *  while any exist. */
  claims: Map<object, WidgetAppPresenceMember>
  /** Whether THIS socket currently tracks (reset on every join). */
  tracked: boolean
  /** Sends waiting for SUBSCRIBED. */
  joinWaiters: Set<(joined: boolean) => void>
}

const registry = new Map<string, ChannelEntry>()

export function appChannelTopic(deploymentId: string, channel: string): string {
  return `widget-app:${deploymentId}:${channel}`
}

/** Unwrap the publisher's envelope (or accept a bare payload) and apply the
 *  receive caps. Null means "drop". Exported for the test, not for callers. */
export function decodeAppEvent(event: unknown, raw: unknown, now = Date.now()): { event: string; payload: unknown; from: string | null; at: number } | null {
  if (typeof event !== 'string' || !event || event.length > EVENT_NAME_MAX) return null
  let body: unknown = raw
  let from: string | null = null
  let at = now
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const env = raw as Record<string, unknown>
    const isEnvelope = 'payload' in env && (typeof env.at === 'number' || 'from' in env)
    if (isEnvelope) {
      body = env.payload
      from = typeof env.from === 'string' && env.from ? env.from : null
      at = typeof env.at === 'number' && Number.isFinite(env.at) ? env.at : now
    }
  }
  try {
    if (body !== undefined && JSON.stringify(body).length > EVENT_PAYLOAD_MAX) return null
  } catch {
    return null
  }
  // Structured-clone through JSON: the payload came from another client.
  try {
    body = body === undefined ? undefined : JSON.parse(JSON.stringify(body))
  } catch {
    return null
  }
  return { event, payload: body, from, at }
}

/** A presence meta off the wire → a roster member. Null for anything without an
 *  id (an anonymous or hand-rolled track). */
function toPresenceMember(raw: unknown): WidgetAppPresenceMember | null {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  if (typeof r.id !== 'string' || !r.id) return null
  return {
    id: r.id,
    username: typeof r.username === 'string' ? r.username : null,
    name: typeof r.name === 'string' ? r.name : null,
    avatarUrl: typeof r.avatarUrl === 'string' ? r.avatarUrl : null
  }
}

function isJoined(rt: RealtimeChannel | null): boolean {
  return (rt as unknown as { state?: string } | null)?.state === 'joined'
}

function deliverMembers(entry: ChannelEntry): void {
  for (const c of entry.consumers) {
    try {
      c.onMembers?.(entry.members.slice())
    } catch (err) {
      console.error('[nexow] widget app channel onMembers', err)
    }
  }
}

function rebuildRoster(entry: ChannelEntry, rt: RealtimeChannel, gen: number): void {
  if (gen !== entry.gen || entry.rt !== rt) return
  // Dedupe by user id: one person on two devices (or two tabs) is one member.
  const seen = new Map<string, WidgetAppPresenceMember>()
  for (const metas of Object.values(rt.presenceState())) {
    for (const meta of metas as unknown[]) {
      const member = toPresenceMember(meta)
      if (member) seen.set(member.id, member)
    }
  }
  entry.members = [...seen.values()]
  deliverMembers(entry)
}

/** Bring the socket's track in line with the claims. Only meaningful once
 *  joined; the SUBSCRIBED callback re-runs it after every (re)join. */
function syncTrack(entry: ChannelEntry): void {
  const rt = entry.rt
  if (!rt || !isJoined(rt)) return
  const user = [...entry.claims.values()].pop()
  if (user) {
    entry.tracked = true
    void rt.track({ ...user })
  } else if (entry.tracked) {
    entry.tracked = false
    void rt.untrack()
  }
}

function deliverJoined(entry: ChannelEntry, joined: boolean): void {
  for (const c of entry.consumers) {
    try {
      c.onJoined?.(joined)
    } catch (err) {
      console.error('[nexow] widget app channel onJoined', err)
    }
  }
}

function settleJoinWaiters(entry: ChannelEntry, joined: boolean): void {
  const waiters = [...entry.joinWaiters]
  entry.joinWaiters.clear()
  for (const w of waiters) w(joined)
}

function whenJoined(entry: ChannelEntry): Promise<boolean> {
  if (isJoined(entry.rt)) return Promise.resolve(true)
  return new Promise((resolve) => {
    const waiter = (joined: boolean) => {
      clearTimeout(timer)
      resolve(joined)
    }
    const timer = setTimeout(() => {
      entry.joinWaiters.delete(waiter)
      resolve(false)
    }, SEND_JOIN_WAIT_MS)
    entry.joinWaiters.add(waiter)
  })
}

function scheduleResub(entry: ChannelEntry, supabase: SupabaseClientT): void {
  if (entry.resubTimer || entry.refCount <= 0) return
  const delay = RESUB_DELAYS_MS[Math.min(entry.attempt, RESUB_DELAYS_MS.length - 1)] ?? 30_000
  entry.attempt += 1
  entry.resubTimer = setTimeout(() => {
    entry.resubTimer = null
    rebind(entry, supabase)
  }, delay)
}

function rebind(entry: ChannelEntry, supabase: SupabaseClientT): void {
  // Detach BEFORE removeChannel: realtime-js delivers a final CLOSED to the
  // removed channel's own callback, and the generation guard must already see
  // a different channel/gen by then.
  const old = entry.rt
  entry.rt = null
  if (old) void supabase.removeChannel(old)
  join(entry, supabase)
}

function join(entry: ChannelEntry, supabase: SupabaseClientT): void {
  const gen = ++entry.gen
  // STABLE topic — every listener of this channel must land on the same string,
  // so no per-subscribe seq here (collisions are handled by the registry +
  // generation guard instead).
  const rt = supabase.channel(appChannelTopic(entry.deploymentId, entry.channel), {
    config: {
      private: true,
      broadcast: { self: false, ack: false }
    }
  })
  entry.rt = rt
  entry.tracked = false

  rt
    .on('broadcast', { event: '*' }, (msg) => {
      if (gen !== entry.gen || entry.rt !== rt) return
      const m = (msg && typeof msg === 'object' ? msg : {}) as Record<string, unknown>
      const decoded = decodeAppEvent(m.event, m.payload)
      if (!decoded) return
      for (const c of entry.consumers) {
        try {
          c.onEvent(decoded.event, decoded.payload, decoded.from, decoded.at)
        } catch (err) {
          console.error('[nexow] widget app channel onEvent', err)
        }
      }
    })
    .on('presence', { event: 'sync' }, () => rebuildRoster(entry, rt, gen))
    .on('presence', { event: 'join' }, () => rebuildRoster(entry, rt, gen))
    .on('presence', { event: 'leave' }, () => rebuildRoster(entry, rt, gen))
    .subscribe((status) => {
      // Generation guard: a removed channel's final CLOSED must not tear down
      // or resubscribe the healthy replacement.
      if (gen !== entry.gen || entry.rt !== rt) return
      if (status === 'SUBSCRIBED') {
        entry.attempt = 0
        syncTrack(entry)
        settleJoinWaiters(entry, true)
        deliverJoined(entry, true)
        return
      }
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        deliverJoined(entry, false)
        scheduleResub(entry, supabase)
      }
    })
}

function teardown(entry: ChannelEntry, supabase: SupabaseClientT): void {
  entry.gen += 1
  settleJoinWaiters(entry, false)
  if (entry.resubTimer) {
    clearTimeout(entry.resubTimer)
    entry.resubTimer = null
  }
  entry.unbindWake?.()
  entry.unbindWake = null
  const rt = entry.rt
  entry.rt = null
  if (rt) void supabase.removeChannel(rt)
  registry.delete(entry.key)
}

/**
 * The bridge-facing API. Capture it in setup context (it closes over the
 * Supabase client); acquire()/release() are then safe to call from postMessage
 * handlers outside any component lifecycle.
 */
export function useWidgetAppChannels() {
  const supabase = useSupabaseClient<Database>()

  function acquire(deploymentId: string, channel: string, consumer: WidgetAppChannelConsumer): WidgetAppChannelHandle {
    const key = `${deploymentId}:${channel}`
    let entry = registry.get(key)
    if (!entry) {
      entry = {
        key,
        deploymentId,
        channel,
        refCount: 0,
        rt: null,
        gen: 0,
        attempt: 0,
        resubTimer: null,
        unbindWake: null,
        consumers: new Set(),
        members: [],
        claims: new Map(),
        tracked: false,
        joinWaiters: new Set()
      }
      registry.set(key, entry)
    }
    const held = entry
    held.consumers.add(consumer)
    held.refCount += 1
    if (isJoined(held.rt)) consumer.onJoined?.(true)
    // A late consumer still needs the roster it missed the presence event for.
    if (held.members.length && consumer.onMembers) {
      try {
        consumer.onMembers(held.members.slice())
      } catch (err) {
        console.error('[nexow] widget app channel onMembers', err)
      }
    }
    if (held.refCount === 1) {
      join(held, supabase)
      held.unbindWake = onWake(() => {
        const state = (held.rt as unknown as { state?: string } | null)?.state
        if (state === 'joined' || state === 'joining') return
        // The OS froze the backoff timer — rejoin now.
        if (held.resubTimer) {
          clearTimeout(held.resubTimer)
          held.resubTimer = null
        }
        held.attempt = 0
        rebind(held, supabase)
      })
    }

    let released = false
    // The claim key: one per handle, so a second copy's untrack never withdraws
    // the first copy's presence.
    const claim = {}
    return {
      async send(event, payload, from) {
        if (released) return false
        if (!(await whenJoined(held))) return false
        const rt = held.rt
        if (released || !rt) return false
        const at = Date.now()
        let status: string
        try {
          status = await rt.send({ type: 'broadcast', event, payload: { payload, from, at } })
        } catch {
          return false
        }
        if (status !== 'ok') return false
        // `self: false` keeps the server from echoing to this socket, so every
        // OTHER consumer sharing it — a second copy of the same app on the
        // canvas — would never hear a local send. Loop it back to them (not the
        // sender), exactly as a remote member would receive it.
        if (!released && held.consumers.size > 1) {
          const decoded = decodeAppEvent(event, { payload, from, at })
          if (decoded) {
            for (const c of held.consumers) {
              if (c === consumer) continue
              try {
                c.onEvent(decoded.event, decoded.payload, decoded.from, decoded.at)
              } catch (err) {
                console.error('[nexow] widget app channel onEvent', err)
              }
            }
          }
        }
        return true
      },
      track(user) {
        if (released) return
        held.claims.set(claim, { ...user })
        syncTrack(held)
      },
      untrack() {
        if (!held.claims.delete(claim)) return
        syncTrack(held)
      },
      members() {
        return held.members.slice()
      },
      release() {
        if (released) return
        released = true
        held.consumers.delete(consumer)
        held.refCount -= 1
        if (held.refCount <= 0) {
          teardown(held, supabase)
          return
        }
        // Still shared: withdraw only this handle's presence claim.
        if (held.claims.delete(claim)) syncTrack(held)
      }
    }
  }

  return { acquire }
}
