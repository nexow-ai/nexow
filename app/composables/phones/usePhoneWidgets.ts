// Which widgets on the canvas are phones — a reactive map the chrome reads
// synchronously (the header cluster, the box menu, the resize snap).
//
// The authoritative test is `readPhoneWidget(code)`, but a widget's code lives
// in IndexedDB and arrives asynchronously, so the places that must decide while
// rendering a menu cannot call it. View.vue (which loads the code) and PhoneEmbed
// (which is only ever mounted for a phone) write here; everything else reads.

export function usePhoneWidgets() {
  const map = useState<Record<string, string>>('nexow-phone-widgets', () => ({}))

  /** Record (phoneId) or clear (null) that `widgetId` is a phone. */
  function set(widgetId: string, phoneId: string | null): void {
    if ((map.value[widgetId] ?? null) === phoneId) return
    if (!phoneId) {
      const next = { ...map.value }
      delete next[widgetId]
      map.value = next
      return
    }
    map.value = { ...map.value, [widgetId]: phoneId }
  }

  function phoneIdFor(widgetId: string): string | undefined {
    return map.value[widgetId]
  }

  function isPhoneWidget(widgetId: string): boolean {
    return widgetId in map.value
  }

  return { map, set, phoneIdFor, isPhoneWidget }
}
