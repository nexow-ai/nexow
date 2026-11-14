// The account's phones, as the server sees them, mirrored live.
//
// A phone's state is SERVER-OWNED (server/utils/phones/advance.ts): the browser
// never decides what the device is doing, it watches the row and asks for
// transitions. This store is that watch — the owner's `phones` and
// `phone_messages` rows over Supabase Realtime, notify-then-fetch (the
// useCopilotRuns pattern: events are advisory, the re-select is the truth) — plus
// the thin API client the overlay, the editor and the menus call.
//
// Errors from the API carry a `code` the components translate; nothing here calls
// `t()`, so it can run from any context (a plugin starts it).

import { computed, ref, type Ref } from 'vue'
import type { Database } from '~/types/database.types'
import { startLiveChannel, type LiveChannel } from '~/sync/liveChannel'
import { PHONE_CLIENT_FIELDS, PHONE_OPTIONAL_FIELDS } from '~/utils/phones/phoneKind'

export type PhoneStatus = 'provisioning' | 'ready' | 'starting' | 'online' | 'stopping' | 'suspended' | 'error' | 'deleting'
export type PhonePauseReason = 'idle' | 'credits' | 'rent' | 'provider' | 'session_cap'

export interface PhoneRow {
  id: string
  status: PhoneStatus
  phase: string | null
  power: 'off' | 'on'
  label: string | null
  /** Null for a phone without a number (the Android device alone) — see
   *  ~/utils/phones/phoneKind. */
  country_code: string | null
  number_type: string | null
  phone_number: string | null
  instance_state: string | null
  online_since: string | null
  last_seen_at: string | null
  billed_until: string | null
  rent_paid_until: string | null
  rent_grace_until?: string | null
  /** When the device was last saved (migration 0215; absent before it). */
  last_saved_at?: string | null
  pause_reason: PhonePauseReason | null
  error: string | null
  created_at: string
  updated_at: string
}

export interface PhoneMessage {
  id: string
  phone_id: string
  direction: string
  from_number: string
  to_number: string
  body: string
  provider_sid: string
  delivered_to_device_at: string | null
  created_at: string
}

export interface PhoneCountry {
  cc: string
  type: 'local' | 'mobile'
  monthlyCents: number
  monthlyCredits: number
  available: boolean
  /** No paperwork between the user and the number (US/CA local). */
  instant?: boolean
  reason?: 'sold_out' | 'bundle_pending' | 'bundle_required' | 'no_price' | null
}

export interface PhoneCountries {
  termsVersion: string
  minuteCents: number
  minuteCredits: number
  /** Minutes without a viewer before an online phone is saved (server config). */
  idleMinutes?: number
  /** The device comes with Google Play. */
  googlePlay?: boolean
  /** False when the deployment has no number provider: device-only phones. */
  numbersAvailable: boolean
  countries: PhoneCountry[]
}

export interface PhoneSession {
  webrtcUrl: string
  accessToken: string
  expiresAt: string | null
  /** The player's file-upload endpoint (APKs install, other files go to Downloads). */
  fileUploadUrl?: string | null
  /** The device's real screen, from its hardware profile. */
  display?: { width: number; height: number; density: number } | null
}

export type PhoneApiCode =
  | 'plan_required'
  | 'not_configured'
  | 'phone_limit'
  | 'online_limit'
  | 'no_slots'
  | 'insufficient_credits'
  | 'rent_unpaid'
  | 'not_online'
  | 'not_ready'
  | 'terms_required'
  | 'country_unavailable'
  | 'numbers_not_configured'
  | 'not_found'
  | 'unknown'

export class PhoneApiError extends Error {
  status: number
  code: PhoneApiCode
  data: Record<string, unknown>
  constructor(status: number, code: PhoneApiCode, message: string, data: Record<string, unknown> = {}) {
    super(message)
    this.name = 'PhoneApiError'
    this.status = status
    this.code = code
    this.data = data
  }
}

const PHONE_BASE_COLUMNS = PHONE_CLIENT_FIELDS.join(', ')
const PHONE_FULL_COLUMNS = [...PHONE_CLIENT_FIELDS, ...PHONE_OPTIONAL_FIELDS].join(', ')
/** Flips to false the first time the database answers "no such column" (the
 *  optional migration is not applied yet): the base list is used from then on. */
let optionalColumns = true

function phoneColumns(): string {
  return optionalColumns ? PHONE_FULL_COLUMNS : PHONE_BASE_COLUMNS
}

function missingColumn(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code
  return code === '42703' || code === 'PGRST204'
}
const MESSAGE_COLUMNS = 'id, phone_id, direction, from_number, to_number, body, provider_sid, delivered_to_device_at, created_at'
const INBOX_LIMIT = 200
const REFRESH_DEBOUNCE_MS = 150

// Module-level: one channel and one set of timers per tab, whatever mounts.
let channel: LiveChannel | null = null
let channelUserId: string | null = null
let refreshTimer: ReturnType<typeof setTimeout> | null = null
const inboxTimers = new Map<string, ReturnType<typeof setTimeout>>()
const inboxes = new Map<string, Ref<PhoneMessage[]>>()
let countriesPromise: Promise<PhoneCountries> | null = null
const drivers = new Map<string, { wants: Map<symbol, number>; timer: ReturnType<typeof setInterval> | null; every: number }>()

function apiErrorFrom(err: unknown): PhoneApiError {
  const e = err as { statusCode?: number; status?: number; data?: { data?: Record<string, unknown>; statusMessage?: string; message?: string }; message?: string } | null
  const status = Number(e?.statusCode ?? e?.status ?? 0)
  const data = (e?.data?.data ?? {}) as Record<string, unknown>
  const raw = typeof data.error === 'string' ? data.error : ''
  const known: PhoneApiCode[] = [
    'plan_required', 'not_configured', 'phone_limit', 'online_limit', 'no_slots', 'insufficient_credits',
    'rent_unpaid', 'not_online', 'not_ready', 'terms_required', 'country_unavailable', 'numbers_not_configured'
  ]
  let code: PhoneApiCode = (known as string[]).includes(raw) ? (raw as PhoneApiCode) : 'unknown'
  if (code === 'unknown' && status === 503) code = 'not_configured'
  if (code === 'unknown' && status === 404) code = 'not_found'
  const message = e?.data?.statusMessage || e?.data?.message || e?.message || 'Phone request failed'
  return new PhoneApiError(status, code, message, data)
}

async function call<T>(path: string, opts: { method?: 'GET' | 'POST' | 'DELETE'; body?: unknown; keepalive?: boolean } = {}): Promise<T> {
  try {
    const res = await $fetch<unknown>(path, {
      method: opts.method ?? 'GET',
      ...(opts.body !== undefined ? { body: opts.body } : {}),
      ...(opts.keepalive ? { keepalive: true } : {})
    })
    return res as T
  } catch (err) {
    throw apiErrorFrom(err)
  }
}

export function usePhones() {
  const supabase = useSupabaseClient<Database>()
  const phones = useState<Record<string, PhoneRow>>('nexow-phones', () => ({}))
  const loaded = useState<boolean>('nexow-phones-loaded', () => false)

  const list = computed(() => Object.values(phones.value).sort((a, b) => a.created_at.localeCompare(b.created_at)))

  function upsertRow(row: PhoneRow): void {
    phones.value = { ...phones.value, [row.id]: row }
  }

  function dropRow(id: string): void {
    if (!(id in phones.value)) return
    const next = { ...phones.value }
    delete next[id]
    phones.value = next
  }

  async function load(userId = channelUserId): Promise<void> {
    if (!userId) return
    let result: { data: unknown; error: unknown }
    try {
      const query = () => supabase.from('phones').select(phoneColumns()).eq('user_id', userId).order('created_at', { ascending: true })
      result = await query()
      if (result.error && optionalColumns && missingColumn(result.error)) {
        optionalColumns = false
        result = await query()
      }
    } catch (err) {
      console.warn('[nexow] phones load failed', err)
      return
    }
    if (result.error || !Array.isArray(result.data) || channelUserId !== userId) return
    const next: Record<string, PhoneRow> = {}
    for (const row of result.data as PhoneRow[]) next[row.id] = row
    phones.value = next
    loaded.value = true
  }

  /** The row, fetching it once when the store has not seen it (a widget mounted
   *  before the boot load, or a phone created on another device). */
  async function ensure(id: string): Promise<PhoneRow | null> {
    const hit = phones.value[id]
    if (hit) return hit
    let { data, error } = await supabase.from('phones').select(phoneColumns()).eq('id', id).maybeSingle()
    if (error && optionalColumns && missingColumn(error)) {
      optionalColumns = false
      ;({ data, error } = await supabase.from('phones').select(phoneColumns()).eq('id', id).maybeSingle())
    }
    if (data) upsertRow(data as unknown as PhoneRow)
    return (data as unknown as PhoneRow | null) ?? null
  }

  function get(id: string): PhoneRow | undefined {
    return phones.value[id]
  }

  function absorb(res: { phone?: PhoneRow | null } | null | undefined, id?: string): PhoneRow | null {
    if (res?.phone) {
      upsertRow(res.phone)
      return res.phone
    }
    if (id && res && 'phone' in res && res.phone === null) dropRow(id)
    return null
  }

  async function sync(id: string): Promise<PhoneRow | null> {
    return absorb(await call<{ phone: PhoneRow | null }>(`/api/phones/${id}/sync`, { method: 'POST', body: {} }), id)
  }

  /** A phone with a number from `countryCode`, or (`withNumber: false`) the
   *  Android device alone. */
  async function create(
    input:
      | { withNumber: true; countryCode: string; numberType?: 'local' | 'mobile'; termsVersion: string; label?: string }
      | { withNumber: false; termsVersion: string; label?: string }
  ): Promise<PhoneRow> {
    const res = await call<{ phone: PhoneRow }>('/api/phones', { method: 'POST', body: input })
    upsertRow(res.phone)
    return res.phone
  }

  async function power(id: string, on: boolean): Promise<PhoneRow | null> {
    return absorb(await call<{ phone: PhoneRow }>(`/api/phones/${id}/power`, { method: 'POST', body: { power: on ? 'on' : 'off' } }), id)
  }

  async function remove(id: string): Promise<void> {
    const res = await call<{ phone: PhoneRow | null }>(`/api/phones/${id}`, { method: 'DELETE' })
    if (res.phone) upsertRow(res.phone)
    else dropRow(id)
  }

  async function retry(id: string): Promise<PhoneRow | null> {
    return absorb(await call<{ phone: PhoneRow }>(`/api/phones/${id}/retry`, { method: 'POST', body: {} }), id)
  }

  function session(id: string): Promise<PhoneSession> {
    return call<PhoneSession>(`/api/phones/${id}/session`, { method: 'POST', body: {} })
  }

  async function heartbeat(id: string): Promise<void> {
    absorb(await call<{ phone: PhoneRow | null }>(`/api/phones/${id}/heartbeat`, { method: 'POST', body: {}, keepalive: true }), id)
  }

  function countries(force = false): Promise<PhoneCountries> {
    if (!countriesPromise || force) {
      countriesPromise = call<PhoneCountries>('/api/phones/countries').catch((err) => {
        countriesPromise = null
        throw err
      })
    }
    return countriesPromise
  }

  // ---- inbox -------------------------------------------------------------------

  function messages(id: string): Ref<PhoneMessage[]> {
    let box = inboxes.get(id)
    if (!box) {
      box = ref<PhoneMessage[]>([])
      inboxes.set(id, box)
    }
    return box
  }

  async function loadMessages(id: string): Promise<void> {
    const box = messages(id)
    const { data, error } = await supabase
      .from('phone_messages')
      .select(MESSAGE_COLUMNS)
      .eq('phone_id', id)
      .order('created_at', { ascending: false })
      .limit(INBOX_LIMIT)
    if (error || !data) return
    box.value = data as unknown as PhoneMessage[]
  }

  function scheduleInbox(phoneId: string | null): void {
    const ids = phoneId ? [phoneId] : [...inboxes.keys()]
    for (const id of ids) {
      if (!inboxes.has(id) || inboxTimers.has(id)) continue
      inboxTimers.set(
        id,
        setTimeout(() => {
          inboxTimers.delete(id)
          void loadMessages(id)
        }, REFRESH_DEBOUNCE_MS)
      )
    }
  }

  async function ackMessage(id: string, mid: string): Promise<void> {
    const box = messages(id)
    const at = new Date().toISOString()
    box.value = box.value.map((m) => (m.id === mid ? { ...m, delivered_to_device_at: at } : m))
    await call(`/api/phones/${id}/messages/${mid}/ack`, { method: 'POST', body: {} })
  }

  async function requeueMessage(id: string, mid: string): Promise<void> {
    const box = messages(id)
    const before = box.value.find((m) => m.id === mid)?.delivered_to_device_at ?? null
    box.value = box.value.map((m) => (m.id === mid ? { ...m, delivered_to_device_at: null } : m))
    try {
      await call(`/api/phones/${id}/messages/${mid}/requeue`, { method: 'POST', body: {} })
    } catch (err) {
      box.value = box.value.map((m) => (m.id === mid ? { ...m, delivered_to_device_at: before } : m))
      throw err
    }
  }

  // ---- the sync driver -------------------------------------------------------------
  //
  // An open phone view keeps its row moving — on deployments with no cron it is
  // the only thing that does (provisioning, starting, saving, and the idle save of
  // a phone nobody streams). One timer per phone per tab, however many views.

  /** Ask for steps every `everyMs` while the returned stop() is not called. The
   *  fastest cadence among a phone's drivers wins. */
  function drive(id: string, everyMs: number): () => void {
    let entry = drivers.get(id)
    if (!entry) {
      entry = { wants: new Map(), timer: null, every: 0 }
      drivers.set(id, entry)
    }
    const key = Symbol('phone-driver')
    entry.wants.set(key, everyMs)
    reschedule(id)
    return () => {
      const e = drivers.get(id)
      if (!e) return
      e.wants.delete(key)
      reschedule(id)
    }
  }

  function reschedule(id: string): void {
    const e = drivers.get(id)
    if (!e) return
    const every = e.wants.size ? Math.min(...e.wants.values()) : 0
    if (every === e.every && (every === 0 || e.timer)) return
    if (e.timer) clearInterval(e.timer)
    e.timer = null
    e.every = every
    if (!every) {
      drivers.delete(id)
      return
    }
    e.timer = setInterval(() => {
      void sync(id).catch(() => {})
    }, every)
  }

  // ---- realtime ------------------------------------------------------------------

  function scheduleRefresh(userId: string): void {
    if (refreshTimer) return
    refreshTimer = setTimeout(() => {
      refreshTimer = null
      void load(userId)
    }, REFRESH_DEBOUNCE_MS)
  }

  function start(userId: string): void {
    if (channelUserId === userId && channel) return
    stop()
    channelUserId = userId
    channel = startLiveChannel({
      name: `phones:${userId}`,
      client: supabase as unknown as Parameters<typeof startLiveChannel>[0]['client'],
      bind: (ch) =>
        ch
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'phones', filter: `user_id=eq.${userId}` },
            () => scheduleRefresh(userId)
          )
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'phone_messages', filter: `user_id=eq.${userId}` },
            (payload) => scheduleInbox(((payload.new as { phone_id?: string } | null)?.phone_id) ?? null)
          ),
      onResync: () => {
        if (channelUserId !== userId) return
        void load(userId)
        scheduleInbox(null)
      }
    })
  }

  function stop(): void {
    channel?.stop()
    channel = null
    channelUserId = null
    if (refreshTimer) {
      clearTimeout(refreshTimer)
      refreshTimer = null
    }
    for (const timer of inboxTimers.values()) clearTimeout(timer)
    inboxTimers.clear()
    for (const d of drivers.values()) if (d.timer) clearInterval(d.timer)
    drivers.clear()
    for (const box of inboxes.values()) box.value = []
    phones.value = {}
    loaded.value = false
    countriesPromise = null
  }

  return {
    phones,
    list,
    loaded,
    get,
    ensure,
    load,
    sync,
    create,
    power,
    remove,
    retry,
    session,
    heartbeat,
    countries,
    messages,
    loadMessages,
    ackMessage,
    requeueMessage,
    drive,
    start,
    stop
  }
}
