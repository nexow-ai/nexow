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
// Only broadcast. No postgres_changes — the collections are read back with
// ctx.db.query, and docs tell a widget to re-read in ctx.onResume because
// realtime never replays. No presence — membership is a durable fact in
// widget_app_members, not socket state. The backend publishes through
// ctx.realtime.publish(channel, event, payload) (the prelude / Nitro, with the
// service role), so the broadcast payload reaching us is the ENVELOPE
//
//     { payload, from: <user id | null>, at: <epoch ms> }
//
// A bare payload (no envelope — a hand-rolled publisher) is accepted too and
// delivered with from=null and at=now, so the sandbox contract holds either way.
//
// Registry shape: a shared, ref-counted entry per key (useWidgetRooms — two
// copies of the same app on the canvas share one socket; a second
// `.channel(sameTopic)` racing `.on()` would throw). Resilience: STABLE topic +
// generation guard + capped-backoff resubscribe + onWake force-rejoin.

import type { RealtimeChannel } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import { onWake } from '~/sync/wake'

export interface WidgetAppChannelConsumer {
  onEvent: (event: string, payload: unknown, from: string | null, at: number) => void
}

export interface WidgetAppChannelHandle {
  release: () => void
}

/** Receive-side caps — the same as rooms. A private topic is RLS-gated, but a
 *  member is still a stranger to the viewer, and the sandbox dispatches on the
 *  exact event name, so an over-long one is dropped rather than truncated. */
const EVENT_NAME_MAX = 64
const EVENT_PAYLOAD_MAX = 8192
/** Resubscribe backoff, the app-wide ladder. */
const RESUB_DELAYS_MS = [2_000, 5_000, 15_000, 30_000]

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
    .subscribe((status) => {
      // Generation guard: a removed channel's final CLOSED must not tear down
      // or resubscribe the healthy replacement.
      if (gen !== entry.gen || entry.rt !== rt) return
      if (status === 'SUBSCRIBED') {
        entry.attempt = 0
        return
      }
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        scheduleResub(entry, supabase)
      }
    })
}

function teardown(entry: ChannelEntry, supabase: SupabaseClientT): void {
  entry.gen += 1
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
        consumers: new Set()
      }
      registry.set(key, entry)
    }
    const held = entry
    held.consumers.add(consumer)
    held.refCount += 1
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
    return {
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
