// The account's device ledger: what Settings → Devices renders, kept live.
//
// Singleton module state (the useDmPresence / useApiKey pattern) because two
// consumers share it and must not each hold their own copy:
//
//   * the Devices tab, which lists and acts on devices;
//   * app/plugins/devices.client.ts, which checks this device in and enforces what
//     comes back — it needs the same live view to notice ITS row being revoked.
//
// Three sources feed one view:
//   1. GET /api/devices — the initial load and manual refresh.
//   2. postgres_changes on user_devices + user_ip_blocks — another device signing
//      one out, or a block added elsewhere, lands here without a poll. This is also
//      the revoke channel: the revoked device receives its own row update.
//   3. A presence channel — who is connected RIGHT NOW. Presence is ephemeral and
//      per-tab, which is exactly the semantics of a green dot; last_seen_at is the
//      durable fallback for everything not currently present.
//
// Presence and row patches ride SEPARATE channels on purpose. Row feeds use a
// unique topic per (re)subscribe (the startLiveChannel idiom — removeChannel is
// fire-and-forget and colliding under one name tears the replacement down). Presence
// MUST share one stable topic across every device of the account, or "Connected now"
// only ever lights up for this browser.

import { computed, ref } from 'vue'
import type { RealtimeChannel } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import {
  type DeviceLoginRecord,
  type DeviceRecord,
  type DevicesResponse,
  type IpBlockRecord
} from '~/devices/deviceContract'
import { deviceKey } from '~/devices/deviceIdentity'
import { startLiveChannel, type LiveChannel } from '~/sync/liveChannel'
import { onWake } from '~/sync/wake'

type DeviceRow = Database['public']['Tables']['user_devices']['Row']
type BlockRow = Database['public']['Tables']['user_ip_blocks']['Row']

const devices = ref<DeviceRecord[]>([])
const logins = ref<DeviceLoginRecord[]>([])
const blocks = ref<IpBlockRecord[]>([])
const onlineKeys = ref<Set<string>>(new Set())
const loading = ref(false)
const error = ref<string | null>(null)
/** True once a load has completed — lets the UI tell "empty" from "not loaded". */
const loaded = ref(false)

let rowsLive: LiveChannel | null = null
let presenceChannel: RealtimeChannel | null = null
let liveUid: string | null = null
/** Generation guard for the presence channel (topic itself stays stable). */
let presenceGen = 0
let unwakePresence: (() => void) | null = null
let presenceResubTimer: ReturnType<typeof setTimeout> | null = null

/** Row → record, mirroring server/utils/deviceRows.ts for realtime payloads. */
function rowToDevice(row: DeviceRow): DeviceRecord {
  return {
    id: row.id,
    deviceKey: row.device_key,
    platform: (row.platform ?? 'unknown') as DeviceRecord['platform'],
    deviceType: (row.device_type ?? 'unknown') as DeviceRecord['deviceType'],
    osVersion: row.os_version,
    browser: row.browser,
    browserVersion: row.browser_version,
    userAgent: row.user_agent,
    ip: row.last_ip,
    city: row.last_city,
    region: row.last_region,
    country: row.last_country,
    countryCode: row.last_country_code,
    latitude: row.last_latitude,
    longitude: row.last_longitude,
    timezone: row.last_timezone,
    org: row.last_org,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
    lastLoginAt: row.last_login_at,
    loginCount: row.login_count,
    revokedAt: row.revoked_at,
    revokedReason: row.revoked_reason
  }
}

function rowToBlock(row: BlockRow): IpBlockRecord {
  return { id: row.id, ip: row.ip, note: row.note, createdAt: row.created_at }
}

/** Newest activity first — the order the panel reads in. */
function sortDevices(list: DeviceRecord[]): DeviceRecord[] {
  return [...list].sort((a, b) => Date.parse(b.lastSeenAt) - Date.parse(a.lastSeenAt))
}

function upsertDevice(record: DeviceRecord): void {
  const next = devices.value.filter((d) => d.id !== record.id)
  next.push(record)
  devices.value = sortDevices(next)
}

export function useDevices() {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()

  const myKey = computed(() => deviceKey())
  /** This browser's own row, if it has checked in. */
  const thisDevice = computed(() => devices.value.find((d) => d.deviceKey === myKey.value) ?? null)
  /** Devices still signed in, this one first — the list people actually act on. */
  const activeDevices = computed(() => {
    const active = devices.value.filter((d) => !d.revokedAt)
    return [...active].sort((a, b) => {
      if (a.deviceKey === myKey.value) return -1
      if (b.deviceKey === myKey.value) return 1
      return Date.parse(b.lastSeenAt) - Date.parse(a.lastSeenAt)
    })
  })
  const revokedDevices = computed(() => devices.value.filter((d) => d.revokedAt))

  function isOnline(record: DeviceRecord): boolean {
    return !record.revokedAt && onlineKeys.value.has(record.deviceKey)
  }

  /** This device's login history, newest first. */
  function loginsFor(deviceId: string): DeviceLoginRecord[] {
    return logins.value.filter((l) => l.deviceId === deviceId)
  }

  async function load(): Promise<void> {
    if (!auth.userId.value) return
    loading.value = true
    error.value = null
    try {
      const data = await $fetch<DevicesResponse>('/api/devices')
      devices.value = sortDevices(data.devices)
      logins.value = data.logins
      blocks.value = data.blocks
      loaded.value = true
    } catch (e) {
      error.value = errorText(e)
    } finally {
      loading.value = false
    }
  }

  /** Refresh only the history (after an action that may have added an entry). */
  async function reloadLogins(): Promise<void> {
    try {
      const data = await $fetch<DevicesResponse>('/api/devices')
      logins.value = data.logins
    } catch {
      // The list the user is looking at is still valid; the next load fixes it.
    }
  }

  // ── actions ────────────────────────────────────────────────────────────────

  /** End one device's session. Realtime delivers the revocation to it. */
  async function revoke(deviceId: string): Promise<boolean> {
    try {
      await $fetch<unknown>('/api/devices/revoke', { method: 'POST', body: { deviceId } })
      // Optimistic: the realtime patch confirms, but the row must not sit there
      // looking active while the round trip completes.
      const found = devices.value.find((d) => d.id === deviceId)
      if (found) upsertDevice({ ...found, revokedAt: new Date().toISOString(), revokedReason: 'user' })
      return true
    } catch (e) {
      error.value = errorText(e)
      return false
    }
  }

  /**
   * Sign out everywhere else — both halves.
   *
   * The server stamps every other device's row (what the UI and the offline
   * heartbeat check read), and supabase.auth.signOut({scope:'others'}) kills those
   * sessions' refresh tokens at GoTrue for real. The token call runs second on
   * purpose: if it fails, the rows are still marked and every one of those devices
   * still signs itself out when it next connects.
   */
  async function revokeOthers(): Promise<boolean> {
    try {
      await $fetch<unknown>('/api/devices/revoke', {
        method: 'POST',
        body: { all: true, keepDeviceKey: myKey.value }
      })
      await supabase.auth.signOut({ scope: 'others' })
      await load()
      return true
    } catch (e) {
      error.value = errorText(e)
      return false
    }
  }

  /** Drop a revoked device's row entirely. */
  async function remove(deviceId: string): Promise<boolean> {
    try {
      await $fetch<unknown>('/api/devices/remove', {
        method: 'POST',
        body: { deviceId, callerDeviceKey: myKey.value }
      })
      devices.value = devices.value.filter((d) => d.id !== deviceId)
      logins.value = logins.value.filter((l) => l.deviceId !== deviceId)
      return true
    } catch (e) {
      error.value = errorText(e)
      return false
    }
  }

  /** Block an address or CIDR range, ending any session currently on it. */
  async function block(ip: string, note?: string): Promise<boolean> {
    try {
      const res = await $fetch<{ block: IpBlockRecord }>('/api/devices/block', {
        method: 'POST',
        body: { ip, note, callerDeviceKey: myKey.value }
      })
      blocks.value = [res.block, ...blocks.value.filter((b) => b.ip !== res.block.ip)]
      // The same call may have revoked devices; re-read rather than guess which.
      await load()
      return true
    } catch (e) {
      error.value = errorText(e)
      return false
    }
  }

  async function unblock(id: string): Promise<boolean> {
    try {
      await $fetch<unknown>('/api/devices/unblock', { method: 'POST', body: { id } })
      blocks.value = blocks.value.filter((b) => b.id !== id)
      return true
    } catch (e) {
      error.value = errorText(e)
      return false
    }
  }

  // ── live ───────────────────────────────────────────────────────────────────

  function rebuildPresence(): void {
    if (!presenceChannel) return
    const state = presenceChannel.presenceState<{ deviceKey?: string }>()
    const keys = new Set<string>()
    for (const entries of Object.values(state)) {
      for (const meta of entries ?? []) if (meta.deviceKey) keys.add(meta.deviceKey)
    }
    onlineKeys.value = keys
  }

  function clearPresenceResub(): void {
    if (presenceResubTimer) {
      clearTimeout(presenceResubTimer)
      presenceResubTimer = null
    }
  }

  function stopPresence(): void {
    clearPresenceResub()
    unwakePresence?.()
    unwakePresence = null
    // Bump the generation so any in-flight CLOSED from the channel we are about
    // to remove cannot schedule a resubscribe after stopLive/reset.
    presenceGen++
    if (presenceChannel) {
      void supabase.removeChannel(presenceChannel)
      presenceChannel = null
    }
    onlineKeys.value = new Set()
  }

  /**
   * Join the account-wide presence topic. The topic is stable (`devices-presence:<uid>`)
   * so every browser of the account sees every other one; the generation counter is
   * what stops a removed channel's final CLOSED from tearing down its replacement.
   */
  function joinPresence(uid: string): void {
    const mine = myKey.value
    const gen = ++presenceGen
    const ch = supabase
      .channel(`devices-presence:${uid}`, {
        // Presence key is the DEVICE, not the account: several tabs on one machine
        // collapse into one green dot, which is what "this device is connected"
        // means to the person reading it.
        config: { presence: { key: mine ?? `anon-${gen}` } }
      })
      .on('presence', { event: 'sync' }, rebuildPresence)
      .on('presence', { event: 'join' }, rebuildPresence)
      .on('presence', { event: 'leave' }, rebuildPresence)
    presenceChannel = ch
    ch.subscribe((status) => {
      if (gen !== presenceGen || presenceChannel !== ch) return
      if (status === 'SUBSCRIBED') {
        if (mine) void ch.track({ deviceKey: mine })
        return
      }
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        schedulePresenceResub(uid)
      }
    })
  }

  function schedulePresenceResub(uid: string): void {
    if (presenceResubTimer || liveUid !== uid) return
    presenceResubTimer = setTimeout(() => {
      presenceResubTimer = null
      if (liveUid !== uid) return
      const old = presenceChannel
      presenceChannel = null
      if (old) void supabase.removeChannel(old)
      joinPresence(uid)
    }, 2_000)
  }

  function ensurePresenceAlive(uid: string): void {
    if (liveUid !== uid) return
    const state = (presenceChannel as unknown as { state?: string } | null)?.state
    if (state === 'joined' || state === 'joining') return
    clearPresenceResub()
    const old = presenceChannel
    presenceChannel = null
    if (old) void supabase.removeChannel(old)
    joinPresence(uid)
  }

  /**
   * Go live for `uid`: subscribe to the two tables and announce this device on the
   * presence channel. Idempotent per account — called from the boot plugin, and
   * again (harmlessly) whenever the panel opens.
   */
  function startLive(uid: string): void {
    if (!import.meta.client) return
    if (rowsLive && liveUid === uid) return
    stopLive()
    liveUid = uid

    // Row patches + gap recovery. Unique topic per join (startLiveChannel); Realtime
    // never replays what a dead socket missed, so every (re)SUBSCRIBE and wake re-reads.
    rowsLive = startLiveChannel({
      name: `devices-rows:${uid}`,
      client: supabase as unknown as Parameters<typeof startLiveChannel>[0]['client'],
      bind: (ch) =>
        ch
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'user_devices', filter: `user_id=eq.${uid}` },
            (payload) => {
              if (payload.eventType === 'DELETE') {
                const gone = payload.old as Partial<DeviceRow>
                if (gone?.id) {
                  devices.value = devices.value.filter((d) => d.id !== gone.id)
                  logins.value = logins.value.filter((l) => l.deviceId !== gone.id)
                }
                return
              }
              upsertDevice(rowToDevice(payload.new as DeviceRow))
            }
          )
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'user_ip_blocks', filter: `user_id=eq.${uid}` },
            (payload) => {
              if (payload.eventType === 'DELETE') {
                const gone = payload.old as Partial<BlockRow>
                if (gone?.id) blocks.value = blocks.value.filter((b) => b.id !== gone.id)
                return
              }
              const row = rowToBlock(payload.new as BlockRow)
              blocks.value = [row, ...blocks.value.filter((b) => b.id !== row.id)]
            }
          ),
      onResync: () => {
        if (liveUid === uid) void load()
      }
    })

    joinPresence(uid)
    unwakePresence = onWake(() => {
      if (liveUid === uid) ensurePresenceAlive(uid)
    })
  }

  /** Drop the channel and every cached row (sign-out, account switch). */
  function stopLive(): void {
    if (rowsLive) {
      rowsLive.stop()
      rowsLive = null
    }
    stopPresence()
    liveUid = null
  }

  function reset(): void {
    stopLive()
    devices.value = []
    logins.value = []
    blocks.value = []
    loaded.value = false
    error.value = null
  }

  return {
    devices,
    activeDevices,
    revokedDevices,
    thisDevice,
    logins,
    blocks,
    onlineKeys,
    loading,
    loaded,
    error,
    myKey,
    isOnline,
    loginsFor,
    load,
    reloadLogins,
    revoke,
    revokeOthers,
    remove,
    block,
    unblock,
    startLive,
    stopLive,
    reset
  }
}

/** A fetch failure's message, preferring the server's statusMessage. */
function errorText(e: unknown): string {
  const err = e as { statusMessage?: string; data?: { statusMessage?: string; message?: string }; message?: string }
  return err?.data?.statusMessage ?? err?.statusMessage ?? err?.data?.message ?? err?.message ?? 'Something went wrong'
}
