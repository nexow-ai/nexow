// Which ctx.data reads a widget actually performs — the raw material a profile
// data API is frozen from.
//
// useWidgetConnections records WHICH VENUE a widget asked for, which is enough to
// offer a "Not connected → Connect" row and nothing more. This records the WHOLE
// CALL (method + venue + params, canonicalized by ~/widgets/dataSignature), which
// is what the publish dialog turns into endpoints: an author can only publish
// reads their widget genuinely made, so a published endpoint replays a known call
// instead of opening a door onto their broker.
//
// Recorded on SUCCESS, not at resolve. An allow-list should contain calls that
// worked — a symbol the venue rejects would otherwise be offered for publication
// and become an endpoint that 502s for every viewer.
//
// Persisted onto the widget head (WidgetRecord.dataCalls) so the list survives a
// reload and reaches the account's other devices — the author may well build on
// one machine and publish from another. Writes are debounced: a dashboard opening
// fires a burst of first-time calls, and each one must not cost a doc.

import { computed } from 'vue'
import { getWidgetRecord, setWidgetDataCalls } from '~/widgets/db'
import {
  dataSignature,
  signatureKey,
  MAX_WIDGET_DATA_CALLS,
  type WidgetDataCall
} from '~/widgets/dataSignature'

/** Coalesce the opening burst into one write per widget. */
const FLUSH_DELAY_MS = 1500

export function useWidgetDataCalls() {
  // widgetId -> recorded calls. Reactive and global, like useWidgetConnections.
  const calls = useState<Record<string, WidgetDataCall[]>>('nexow:widget-data-calls', () => ({}))
  const timers = useState<Record<string, ReturnType<typeof setTimeout> | undefined>>(
    'nexow:widget-data-calls-timers',
    () => ({})
  )

  function listFor(widgetId: string): WidgetDataCall[] {
    return calls.value[widgetId] ?? []
  }

  function scheduleFlush(widgetId: string): void {
    if (!import.meta.client) return
    const existing = timers.value[widgetId]
    if (existing) clearTimeout(existing)
    timers.value[widgetId] = setTimeout(() => {
      timers.value[widgetId] = undefined
      // Fire-and-forget: the in-memory copy is already correct, and this is a
      // convenience for later publishing, never a correctness dependency.
      void setWidgetDataCalls(widgetId, listFor(widgetId)).catch(() => {})
    }, FLUSH_DELAY_MS)
  }

  /**
   * Record one successful call. No-op when the method is not publishable, when the
   * params cannot be canonicalized, or when this exact call is already known — so
   * the hot path costs a map lookup and nothing reactive.
   */
  function record(widgetId: string, method: string, venueId: string, params: unknown): void {
    const call = dataSignature(method, venueId, (params ?? {}) as Record<string, unknown>)
    if (!call) return
    const list = listFor(widgetId)
    const key = signatureKey(call)
    if (list.some((c) => signatureKey(c) === key)) return
    // Oldest-wins at the cap: the first calls a widget makes on load are its
    // structural ones, and a widget churning through variants (a symbol picker
    // driven by a viewer) must not evict them.
    if (list.length >= MAX_WIDGET_DATA_CALLS) return
    calls.value = { ...calls.value, [widgetId]: [...list, call] }
    scheduleFlush(widgetId)
  }

  /** Seed from the persisted head so the publish dialog is populated before the
   *  widget has re-issued anything. Never overwrites what this session observed —
   *  live observation is strictly better information than a stored summary. */
  async function hydrateFor(widgetId: string): Promise<void> {
    if (listFor(widgetId).length) return
    try {
      const stored = (await getWidgetRecord(widgetId))?.dataCalls ?? []
      if (!stored.length || listFor(widgetId).length) return
      calls.value = { ...calls.value, [widgetId]: stored }
    } catch {
      // A widget with no record yet is the normal case, not an error.
    }
  }

  /** Reactive view for the publish dialog. */
  function dataCalls(widgetId: string | (() => string)) {
    const id = () => (typeof widgetId === 'function' ? widgetId() : widgetId)
    return computed(() => listFor(id()))
  }

  function clear(widgetId: string): void {
    if (!calls.value[widgetId]) return
    const next = { ...calls.value }
    delete next[widgetId]
    calls.value = next
    void setWidgetDataCalls(widgetId, []).catch(() => {})
  }

  return { record, hydrateFor, dataCalls, listFor, clear }
}
