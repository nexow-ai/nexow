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
    usage.value = { ...usage.value, [widgetId]: [...list, u] }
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

  return { usage, record, usageFor, clear }
}
