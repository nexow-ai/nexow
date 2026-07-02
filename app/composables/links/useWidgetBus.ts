// The host-side routing hub for inter-widget Links. Widgets are isolated iframes;
// each WidgetRuntime owns a per-widget bridge that posts a widget's emit() up here
// and accepts deliveries back. Because the bridge is per-widget, routing has to
// live in a shared place — so the live registries below are a MODULE-LEVEL store
// (client-only), not useState: they hold non-serializable iframe callbacks that
// must never go through Nuxt's payload. Reactive Link *data* still comes from
// useLinks (useState); this hub only reads it to decide routing.
//
// Flow: widget A emit('symbol') -> A's bridge -> publish() -> for each enabled Link
// touching A, feed the Link's hidden iframe -> the Link's connect() maps it and
// calls toB() -> emitFromLink() -> deliver into widget B -> B's on('symbol') fires.
//
// Loop guard: bidirectional links (and widgets that re-emit their own state on
// change) would echo forever. We suppress the bounce-back with short-lived echo
// cancellation: whatever we just delivered into a widget is remembered briefly,
// and if that same widget immediately re-emits the identical topic+value we drop
// it instead of routing it back. This breaks the canonical A<->B mirror loop while
// still letting a genuinely new value through.

import { useLinks } from '~/composables/links/useLinks'

type Deliver = (topic: string, payload: unknown) => void
type Feed = (from: 'A' | 'B', topic: string, payload: unknown) => void

// Module-level singletons (client-only). Keyed by widget id / link id.
const bridges = new Map<string, Deliver>()
const linkRuntimes = new Map<string, Feed>()

// Echo cancellation: widgetId -> topic -> { hash, time }.
//
// Known limitations of this value-based scheme (acceptable for the mirror cases it
// targets; documented so they aren't mistaken for bugs):
//  - Single slot per (widgetId, topic): if one widget is fed the same topic by two
//    bidirectional links, the second delivery overwrites the first's record, so
//    only one bounce is suppressed.
//  - A genuine user re-emit of the *identical* topic+value within the window right
//    after a delivery is indistinguishable from an echo and is dropped. Because the
//    record is consumed on match, this only affects the single immediate re-emit.
const echo = new Map<string, Map<string, { hash: string; time: number }>>()
const ECHO_WINDOW_MS = 2000

function hashOf(payload: unknown): string {
  try {
    return JSON.stringify(payload ?? null)
  } catch {
    return String(payload)
  }
}

function now(): number {
  // Date.now is fine in the browser; the hub is client-only. The fallback must be
  // a real clock (not 0) or every record would read as "fresh" forever and drop
  // all repeats.
  return typeof performance !== 'undefined' ? performance.now() : Date.now()
}

function recordEcho(widgetId: string, topic: string, payload: unknown) {
  let byTopic = echo.get(widgetId)
  if (!byTopic) {
    byTopic = new Map()
    echo.set(widgetId, byTopic)
  }
  byTopic.set(topic, { hash: hashOf(payload), time: now() })
}

/** True if this emit is just the echo of something we delivered moments ago. */
function consumeEcho(widgetId: string, topic: string, payload: unknown): boolean {
  const rec = echo.get(widgetId)?.get(topic)
  if (!rec) return false
  const fresh = now() - rec.time < ECHO_WINDOW_MS
  if (fresh && rec.hash === hashOf(payload)) {
    echo.get(widgetId)!.delete(topic)
    return true
  }
  return false
}

export function useWidgetBus() {
  const { links } = useLinks()

  function registerBridge(widgetId: string, deliver: Deliver) {
    bridges.set(widgetId, deliver)
  }
  function unregisterBridge(widgetId: string) {
    bridges.delete(widgetId)
    echo.delete(widgetId)
  }

  function registerLink(linkId: string, feed: Feed) {
    linkRuntimes.set(linkId, feed)
  }
  function unregisterLink(linkId: string) {
    linkRuntimes.delete(linkId)
  }

  function deliverToWidget(widgetId: string, topic: string, payload: unknown) {
    const deliver = bridges.get(widgetId)
    if (!deliver) return
    recordEcho(widgetId, topic, payload)
    deliver(topic, payload)
  }

  /** A widget emitted an event: route it through every enabled Link it touches. */
  function publish(sourceWidgetId: string, topic: string, payload: unknown) {
    if (consumeEcho(sourceWidgetId, topic, payload)) return
    for (const link of links.value) {
      if (!link.enabled) continue
      let side: 'A' | 'B' | null = null
      if (link.sourceWidgetId === sourceWidgetId) side = 'A'
      else if (link.bidirectional && link.targetWidgetId === sourceWidgetId) side = 'B'
      if (!side) continue
      linkRuntimes.get(link.id)?.(side, topic, payload)
    }
  }

  /** A Link's connect() called toA/toB: deliver into the resolved widget. */
  function emitFromLink(linkId: string, to: 'A' | 'B', topic: string, payload: unknown) {
    const link = links.value.find((l) => l.id === linkId)
    if (!link) return
    const widgetId = to === 'B' ? link.targetWidgetId : link.sourceWidgetId
    deliverToWidget(widgetId, topic, payload)
  }

  return { registerBridge, unregisterBridge, registerLink, unregisterLink, publish, emitFromLink }
}
