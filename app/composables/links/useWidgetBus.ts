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
// change) would echo forever. We suppress the bounce-back with consume-once echo
// cancellation: whatever we just delivered into a widget is remembered, and if that
// same widget's very next emit of the topic carries the identical value we drop it
// (consuming the record) instead of routing it back. This breaks the canonical
// A<->B mirror loop while still letting a genuinely new value through.
//
// Routing index: publish()/emitFromLink() used to linear-scan the whole links
// array on every emit/delivery. They now go through a derived index (widgetId ->
// routes, linkId -> link) that is rebuilt only when links.value changes identity —
// useLinks reassigns the ref on every mutation, so an identity check is enough and
// we avoid wiring a watcher into this module-level (non-component) scope.

import { ref } from 'vue'
import { useLinks } from '~/composables/links/useLinks'
import type { Link } from '~/widgets/db/linkDb'

type Deliver = (topic: string, payload: unknown) => void
type Feed = (from: 'A' | 'B', topic: string, payload: unknown) => void

// Module-level singletons (client-only). Keyed by widget id / link id.
const bridges = new Map<string, Deliver>()
const linkRuntimes = new Map<string, Feed>()

/** What a Link forwarded, for the editor's "Test it" bar (see LinksTestBar). */
export interface LinkDelivery {
  topic: string
  payload: unknown
  /** The widget it was aimed at. */
  widgetId: string
  /** False when that widget has no mounted iframe — it's on another screen, or it IS
   *  the widget whose editor you're looking at, so nothing could receive it. */
  received: boolean
  at: number
}

// Only ONE link is ever under test, and recording every delivery would put a reactive
// write on the hot path of a link that forwards a tick stream. So the recorder is off
// until an editor asks for it by id.
const _lastDelivery = ref<LinkDelivery | null>(null)
let _watchedLink: string | null = null

/** Start (or, with null, stop) recording what one Link forwards. */
export function watchLinkDeliveries(linkId: string | null): void {
  _watchedLink = linkId
  _lastDelivery.value = null
}

// Echo cancellation: widgetId -> topic -> last-delivered value hash.
//
// Known limitations of this value-based scheme (acceptable for the mirror cases it
// targets; documented so they aren't mistaken for bugs):
//  - Single slot per (widgetId, topic): if one widget is fed the same topic by two
//    bidirectional links, the second delivery overwrites the first's record, so
//    only one bounce is suppressed.
//  - A genuine user re-emit of the *identical* topic+value right after a delivery is
//    indistinguishable from an echo and is dropped. Because the record is consumed
//    on match, this only affects that single immediate re-emit; the next identical
//    emit goes through. Dropping the old time window means a slow (>2s) round-trip
//    is now still suppressed, at the cost of that one-shot ambiguity.
const echo = new Map<string, Map<string, string>>()

function hashOf(payload: unknown): string {
  try {
    return JSON.stringify(payload ?? null)
  } catch {
    return String(payload)
  }
}

function recordEcho(widgetId: string, topic: string, payload: unknown) {
  let byTopic = echo.get(widgetId)
  if (!byTopic) {
    byTopic = new Map()
    echo.set(widgetId, byTopic)
  }
  byTopic.set(topic, hashOf(payload))
}

/** True if this emit is just the echo of the value we last delivered for the topic. */
function consumeEcho(widgetId: string, topic: string, payload: unknown): boolean {
  const byTopic = echo.get(widgetId)
  const prev = byTopic?.get(topic)
  if (prev === undefined) return false
  if (prev === hashOf(payload)) {
    byTopic!.delete(topic)
    return true
  }
  return false
}

// --- Derived routing index (rebuilt on links.value identity change) ---------
type Route = { linkId: string; side: 'A' | 'B' }
let _indexedFrom: Link[] | null = null
let _routesByWidget = new Map<string, Route[]>()
let _linksById = new Map<string, Link>()

function pushRoute(map: Map<string, Route[]>, widgetId: string, route: Route) {
  const arr = map.get(widgetId)
  if (arr) arr.push(route)
  else map.set(widgetId, [route])
}

/** Rebuild the widget->routes / id->link indexes if the links array changed. */
function ensureIndex(all: Link[]) {
  if (_indexedFrom === all) return
  _indexedFrom = all
  const routes = new Map<string, Route[]>()
  const byId = new Map<string, Link>()
  for (const link of all) {
    byId.set(link.id, link)
    if (!link.enabled) continue
    // The source widget (A) always routes forward.
    pushRoute(routes, link.sourceWidgetId, { linkId: link.id, side: 'A' })
    // On a bidirectional link the target widget (B) also routes back.
    if (link.bidirectional) pushRoute(routes, link.targetWidgetId, { linkId: link.id, side: 'B' })
  }
  _routesByWidget = routes
  _linksById = byId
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
    ensureIndex(links.value)
    const routes = _routesByWidget.get(sourceWidgetId)
    if (!routes) return
    for (const r of routes) linkRuntimes.get(r.linkId)?.(r.side, topic, payload)
  }

  /** A Link's connect() called toA/toB: deliver into the resolved widget. */
  function emitFromLink(linkId: string, to: 'A' | 'B', topic: string, payload: unknown) {
    ensureIndex(links.value)
    const link = _linksById.get(linkId)
    if (!link) return
    const widgetId = to === 'B' ? link.targetWidgetId : link.sourceWidgetId
    if (linkId === _watchedLink) {
      _lastDelivery.value = { topic, payload, widgetId, received: bridges.has(widgetId), at: Date.now() }
    }
    deliverToWidget(widgetId, topic, payload)
  }

  /**
   * Feed one Link's runtime directly, as if the widget on `from` had emitted it.
   *
   * Deliberately NOT publish(): that routes through every link the widget touches and
   * runs the echo guard first, so a test event identical to the last delivered value
   * would be silently swallowed — the one case where the user is entitled to see
   * something happen. Returns false when the Link has no running iframe (disabled, no
   * code yet, or its canvas isn't mounted), which is itself the answer.
   */
  function simulateForLink(linkId: string, from: 'A' | 'B', topic: string, payload: unknown): boolean {
    const feed = linkRuntimes.get(linkId)
    if (!feed) return false
    feed(from, topic, payload)
    return true
  }

  /** Deliver a topic to EVERY mounted widget (they filter by their own ctx.on).
   *  Used for bot signals, which aren't Link-routed: a bot's signal fans out under
   *  `bot:<id>`, and only widgets subscribed to that topic react. No echo-loop risk
   *  — the server never re-emits a delivery. */
  function broadcast(topic: string, payload: unknown) {
    for (const [widgetId, deliver] of bridges) {
      recordEcho(widgetId, topic, payload)
      deliver(topic, payload)
    }
  }

  return {
    registerBridge,
    unregisterBridge,
    registerLink,
    unregisterLink,
    publish,
    emitFromLink,
    broadcast,
    simulateForLink,
    watchLinkDeliveries,
    lastDelivery: _lastDelivery
  }
}
