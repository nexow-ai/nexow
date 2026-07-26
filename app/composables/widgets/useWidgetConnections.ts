// Tracks which venues (and, when pinned, which specific connection/account) a
// widget's runtime actually resolved data requests to. The bridge records here as
// it dispatches ctx.data.* requests (see useWidgetBridge); the header's
// connections popover reads it back. Keyed by widget id and shared app-wide via
// useState so every header/runtime instance sees the same usage.
//
// This is the accurate half of "what connections is this widget using" — it
// reflects venues the bridge genuinely picked, including auto-detected providers.
// The static code scan (scanWidgetCode) covers venues named before a request runs
// and custom, non-bridge fetches. The popover merges both.
//
// PERSISTED, not just in memory. It used to live only in useState, so after a reload — before
// the widget had re-issued its requests — and on every OTHER device, the popover fell back to
// the static scan alone. That scan misses every call which omits a `provider:` literal, i.e.
// exactly the calls that depend on venue auto-selection, so the widgets whose venue was least
// obvious were the ones whose venue the UI could not name. The venue list is small, so it rides
// the widget head (see setWidgetVenues) rather than a collection of its own.

import { getWidgetRecord, setWidgetVenues } from '~/widgets/db'

export interface WidgetVenueUsage {
  venueId: string
  /** Set when the request pinned a specific connection by id. */
  connectionId?: string
  /** Set when the request pinned a specific sub-account by id or label. */
  account?: string
}

export function useWidgetConnections() {
  // widgetId -> resolved venue usages. Reactive and global.
  const usage = useState<Record<string, WidgetVenueUsage[]>>('nexow:widget-conn-usage', () => ({}))

  function keyOf(u: WidgetVenueUsage): string {
    return `${u.venueId}|${u.connectionId ?? ''}|${u.account ?? ''}`
  }

  /** Record a resolved usage. No-op (no reactive write) when already tracked. */
  function record(widgetId: string, u: WidgetVenueUsage): void {
    const list = usage.value[widgetId] ?? []
    const k = keyOf(u)
    if (list.some((x) => keyOf(x) === k)) return
    const next = [...list, u]
    usage.value = { ...usage.value, [widgetId]: next }
    // Persist the venue set so it survives a reload and reaches the account's other devices.
    // Fire-and-forget: this is a display aid, and the in-memory copy is already correct.
    void setWidgetVenues(widgetId, next.map((x) => x.venueId)).catch(() => {})
  }

  /**
   * Seed the in-memory usage from the persisted venue list, so the popover is populated before
   * the widget has re-issued a single request. Never overwrites what this session observed —
   * live observation is strictly better information than a stored summary.
   */
  async function hydrateFor(widgetId: string): Promise<void> {
    if (usage.value[widgetId]?.length) return
    try {
      const stored = (await getWidgetRecord(widgetId))?.venues ?? []
      if (!stored.length || usage.value[widgetId]?.length) return
      usage.value = { ...usage.value, [widgetId]: stored.map((venueId) => ({ venueId })) }
    } catch {
      /* the static scan still covers the common case */
    }
  }

  function usageFor(widgetId: string): WidgetVenueUsage[] {
    return usage.value[widgetId] ?? []
  }

  /** Drop a widget's usage (e.g. its iframe rebooted onto freshly generated code). */
  function clear(widgetId: string): void {
    if (!(widgetId in usage.value)) return
    const next = { ...usage.value }
    delete next[widgetId]
    usage.value = next
  }

  return { usage, record, usageFor, hydrateFor, clear }
}
