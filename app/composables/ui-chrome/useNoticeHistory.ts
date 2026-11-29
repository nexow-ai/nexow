// The account's history of everything the platform has told it — badge unlocks,
// promos, tips, toasts, alerts and errors — as a reactive newest-first list over the
// durable notice store (app/account/noticeDb.ts).
//
// The notify sink (plugins/notify.client.ts) records each notice AFTER the
// identical-title throttle, so the log matches what the user actually saw; emitters
// that never raise a toast (a badge unlock, whose UX is the celebration modal) call
// record() directly. Account → Notices renders and charts it.
//
// Module-level refs make it a singleton (like useUsage) so every recorder and the
// Account panel share one list without a provider. record() is fire-and-forget: a
// notice must never break or delay the thing that raised it.

import { computed, ref } from 'vue'
import {
  addNoticeEvent,
  clearNoticeEvents,
  getNoticeEvents,
  isNoticeEvent,
  putNoticeEvents,
  MAX_NOTICE_EVENTS,
  type NoticeEvent,
  type NoticeInput
} from '~/account/noticeDb'
import { registerCollectionApplier } from '~/sync/replicator'

/** Newest first. */
const _entries = ref<NoticeEvent[]>([])
const _loaded = ref(false)
let _loading: Promise<void> | null = null
let _applierBound = false

/**
 * The unread watermark for ALERT notices — the one kind that asks for attention (a
 * backend's ctx.notify, a quota warning). Device-local on purpose: "seen" is a fact
 * about this screen, not the account, and it replaced the alert inbox's
 * `nexow-inbox-seen` when backend alerts moved into this history. Alerts newer than
 * it count toward the app-icon badge (useAppBadge) until the Notices tab is opened.
 */
const SEEN_KEY = 'nexow-notices-seen'

function readSeen(): number {
  if (typeof localStorage === 'undefined') return 0
  try {
    const v = Number(localStorage.getItem(SEEN_KEY))
    return Number.isFinite(v) ? v : 0
  } catch {
    return 0
  }
}

const _lastSeen = ref<number>(readSeen())

/**
 * The trades a cloud agent placed arrive here as server-written rows, with no toast of
 * their own: the app may not even have been open. Every list read diffs against the ids
 * it already knew and hands the NEW cloud trades to ~/widgets/autoTrade, which toasts the
 * ones placed during this session and sums up the ones placed while the app was closed.
 */
const _sessionStart = Date.now()
let _known: Set<string> | null = null

function announceCloudTrades(entries: NoticeEvent[]): void {
  const known = _known
  _known = new Set(entries.map((e) => e.id))
  if (!import.meta.client) return
  const fresh = entries.filter((e) => !known?.has(e.id) && e.source === 'trading' && e.meta?.cloud === true)
  if (!fresh.length) return
  void import('~/widgets/autoTrade')
    .then((m) => m.toastCloudTrades(fresh, { sessionStart: _sessionStart, seen: _lastSeen.value }))
    .catch(() => undefined)
}

/** The device-local log this store replaces. Drained into the store on first load. */
const LEGACY_KEY = 'nexow-notice-history'

/** A row of the legacy log: {id, at, level, title, description?} — no kind/source. */
function legacyEntries(): NoticeEvent[] {
  if (typeof localStorage === 'undefined') return []
  let raw: string | null = null
  try {
    raw = localStorage.getItem(LEGACY_KEY)
  } catch {
    return []
  }
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .map((e): NoticeEvent | null => {
        const row = e as Partial<NoticeEvent>
        if (typeof row?.title !== 'string' || typeof row?.at !== 'number') return null
        return {
          id: typeof row.id === 'string' ? row.id : crypto.randomUUID(),
          at: row.at,
          level: row.level ?? 'info',
          // The legacy log only knew the level, so the kind is inferred the same way
          // an untagged notify() call is (see kindForLevel in plugins/notify.client).
          kind: row.level === 'error' ? 'error' : row.level === 'warn' ? 'alert' : 'system',
          source: 'app',
          title: row.title,
          ...(typeof row.description === 'string' ? { description: row.description } : {})
        }
      })
      .filter((e): e is NoticeEvent => !!e)
      .slice(0, MAX_NOTICE_EVENTS)
  } catch {
    return []
  }
}

/**
 * Move the legacy localStorage log into the durable store, once.
 *
 * The key is dropped only after the rows are VERIFIABLY in the store: in cloud mode a
 * write before the session is known is a silent no-op (the outbox drops unstamped
 * writes), and deleting the only copy of the account's history on the strength of a
 * write that went nowhere is exactly the data loss this feature exists to end.
 */
async function drainLegacyLog(): Promise<void> {
  if (typeof localStorage === 'undefined') return
  const legacy = legacyEntries()
  if (legacy.length) {
    await putNoticeEvents(legacy)
    const stored = new Set((await getNoticeEvents()).map((e) => e.id))
    if (!legacy.every((e) => stored.has(e.id))) return
  } else if (localStorage.getItem(LEGACY_KEY) == null) {
    return
  }
  try {
    localStorage.removeItem(LEGACY_KEY)
  } catch { /* the rows are safe; a stuck key just re-drains harmlessly next boot */ }
}

async function loadOnce(): Promise<void> {
  try {
    await drainLegacyLog()
    _entries.value = await getNoticeEvents()
    announceCloudTrades(_entries.value)
  } catch (err) {
    console.warn('[nexow] could not load the notice history', err)
  } finally {
    _loaded.value = true
  }
}

export function useNoticeHistory() {
  // Another device recording a notice should show up here without a reload — the
  // history is the account's, not the device's.
  if (!_applierBound && import.meta.client) {
    _applierBound = true
    registerCollectionApplier('notice', () => {
      if (_loaded.value) void refresh()
    })
  }

  /** Read the store into the reactive list. Concurrent callers share one read. */
  async function load(): Promise<void> {
    if (!import.meta.client) return
    if (_loaded.value) return
    _loading ??= loadOnce().finally(() => { _loading = null })
    return _loading
  }

  async function refresh(): Promise<void> {
    if (!import.meta.client) return
    try {
      _entries.value = await getNoticeEvents()
      announceCloudTrades(_entries.value)
    } catch (err) {
      console.warn('[nexow] could not refresh the notice history', err)
    }
  }

  /**
   * Persist one notice. Fire-and-forget by design — the caller is usually mid-toast,
   * and history-keeping must never throw back into it. The reactive list is updated
   * optimistically so an open Notices tab shows the row immediately.
   */
  function record(input: NoticeInput): void {
    if (!import.meta.client) return
    void addNoticeEvent(input)
      .then((event) => {
        _entries.value = [event, ..._entries.value.filter((e) => e.id !== event.id)]
          .slice(0, MAX_NOTICE_EVENTS)
      })
      .catch((err) => {
        console.warn('[nexow] could not record a notice', err)
      })
  }

  async function clear(): Promise<void> {
    _entries.value = []
    await clearNoticeEvents()
  }

  /** Alert notices newer than the watermark — the badge's share of the history. */
  const unreadAlerts = computed(() =>
    _entries.value.reduce((n, e) => n + (e.kind === 'alert' && e.at > _lastSeen.value ? 1 : 0), 0)
  )

  /** Mark everything currently in the history as seen (the Notices tab on open). */
  function markSeen(): void {
    _lastSeen.value = Date.now()
    if (typeof localStorage === 'undefined') return
    try {
      localStorage.setItem(SEEN_KEY, String(_lastSeen.value))
    } catch { /* private mode / quota — the in-memory watermark still clears the badge */ }
  }

  return { entries: _entries, loaded: _loaded, lastSeen: _lastSeen, unreadAlerts, load, refresh, record, clear, markSeen }
}

/** Test hook: drop the singleton so each case starts from an empty history. */
export function __resetNoticeHistory(): void {
  _known = null
  _entries.value = []
  _loaded.value = false
  _loading = null
  _lastSeen.value = readSeen()
}

export { isNoticeEvent, type NoticeEvent }
