// The host-side routing hub for inter-widget Wires. Widgets are isolated iframes;
// each WidgetRuntime owns a per-widget bridge that posts a widget's emit() up here
// and accepts deliveries back. Because the bridge is per-widget, routing has to
// live in a shared place — so the live registries below are a MODULE-LEVEL store
// (client-only), not useState: they hold non-serializable iframe callbacks that
// must never go through Nuxt's payload. Reactive Wire *data* still comes from
// useLinks (useState); this hub only reads it to decide routing.
//
// ─────────────────────────── what a wire network is ───────────────────────────
//
// A wire is an edge, and wires compose into a GRAPH. Wiring A→B and B→C has to
// carry a change from A all the way to C, and wiring a hub (A↔B, A↔C) has to carry
// a pick in B across to C. Neither used to happen:
//
//  · Propagation stopped at the first hop, because only a widget's OWN emit was
//    routed. A widget that is handed a value by a wire does not necessarily re-emit
//    it — the codegen contract explicitly tells widgets to emit on USER changes and
//    to guard against re-emitting what they were just given — so the second hop had
//    nothing to fire it. So the host now propagates a DELIVERY onward itself: feeding
//    a widget also routes that value through the widget's other wires. The wire graph
//    is traversed by the host, not by hoping every widget echoes.
//
//  · And the loop guard used to eat the rest. It compared VALUES: whatever was last
//    delivered to a widget was remembered, and that widget's next emit of the same
//    topic+value was DROPPED. That does break the A↔B mirror loop, but it cannot tell
//    a bounce from a continuation, so it also killed every onward hop — and it
//    swallowed a genuine user re-pick of the value the widget already had.
//
// ───────────────────────────── the loop guard now ─────────────────────────────
//
// Causality, not value equality. One user action opens a TRACE, and every hop it
// causes carries that trace id along: host → wire iframe → host → widget iframe →
// (a synchronous re-emit) → host. A trace remembers the (node, topic) pairs it has
// already passed through, and never enters one twice. So:
//
//   · a bounce is impossible      — the wire/widget it came from is already visited;
//   · a chain still propagates    — the NEXT wire is not;
//   · values are never compared   — re-picking the value you already have works, and
//                                   one wire may emit two topics from one input.
//
// The trace id crosses into the sandboxes, which tag any emit made synchronously
// inside a delivery handler with it (see SANDBOX_VERSION's bus:deliver/link:in). For
// the one case that tag cannot cover — a widget that re-emits ASYNCHRONOUSLY, after
// an await — the host keeps a short (topic, value) memo of what it just delivered and
// ADOPTS the original trace when that emit shows up. Note the difference from the old
// scheme: adopting continues the propagation minus the hop it came from, where
// dropping ended it.

import { ref, shallowRef } from 'vue'
import { useLinks } from '~/composables/links/useLinks'
import type { Link } from '~/widgets/db/linkDb'

/** Deliver into one mounted widget frame. `trace` is opaque — the frame echoes it
 *  back on any emit it makes while handling this delivery. */
type Deliver = (topic: string, payload: unknown, trace?: string) => void
/** Feed one wire runtime from side A or B, carrying the same trace. */
type Feed = (from: 'A' | 'B', topic: string, payload: unknown, trace?: string) => void

// Module-level singletons (client-only).
//
// A widget id maps to a SET of frames, not to one: the same widget legitimately runs
// in more than one place (its canvas box and the Stats tab's live preview), and a
// single slot meant the second mount stole the wire and the first unmount killed it
// for both. Every mounted frame of a wired widget receives.
const bridges = new Map<string, Set<Deliver>>()
// A wire, by contrast, must have exactly ONE runtime — two would double every
// forward — which LinksHost guarantees by electing a single owner. The identity
// check on unregister is the backstop: a late teardown must never unregister the
// feed that replaced it.
const linkRuntimes = new Map<string, Feed>()

/** What a Wire forwarded, for the editor's "Test it" bar (see LinksTestBar). */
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

// Only ONE wire is ever under test, and recording every delivery would put a reactive
// write on the hot path of a wire that forwards a tick stream. So the recorder is off
// until an editor asks for it by id.
const _lastDelivery = ref<LinkDelivery | null>(null)
let _watchedLink: string | null = null

/** Start (or, with null, stop) recording what one Wire forwards. */
export function watchLinkDeliveries(linkId: string | null): void {
  _watchedLink = linkId
  _lastDelivery.value = null
}

// --- Visible activity -------------------------------------------------------
//
// A wire used to be invisible at work: you picked a symbol in A, and if B didn't change
// there was no way to tell a wire that never fired from one that delivered into a widget
// that ignored it. So the hub publishes WHAT each wire last carried and WHEN each widget
// last received, for the canvas (the widget's wire port pings) and the Wires tab (each
// row says what it carried and how long ago).
//
// THROTTLED, because this sits on the delivery path and a wire may forward a tick
// stream: the reactive maps are replaced at most once per ACTIVITY_FLUSH_MS, whatever the
// rate. Leading edge — the first event after a quiet spell shows immediately, which is
// the one a person is watching for after clicking — then trailing, so the last value of
// a burst is the one that sticks.

/** What one wire last delivered. */
export interface WireActivity {
  topic: string
  /** The widget it delivered into. */
  widgetId: string
  at: number
}

const ACTIVITY_FLUSH_MS = 250

const _wireActivity = shallowRef<ReadonlyMap<string, WireActivity>>(new Map())
const _widgetActivity = shallowRef<ReadonlyMap<string, number>>(new Map())
const pendingWire = new Map<string, WireActivity>()
const pendingWidget = new Map<string, number>()
let activityTimer: ReturnType<typeof setTimeout> | null = null
let lastActivityFlush = 0

function flushActivity() {
  activityTimer = null
  lastActivityFlush = Date.now()
  if (pendingWire.size) _wireActivity.value = new Map([..._wireActivity.value, ...pendingWire])
  if (pendingWidget.size) _widgetActivity.value = new Map([..._widgetActivity.value, ...pendingWidget])
  pendingWire.clear()
  pendingWidget.clear()
}

/** The activity maps alone, for surfaces that only DISPLAY it — one per widget box, so
 *  this must not pull in useWidgetBus (which instantiates the whole wire store). */
export function useWireActivity() {
  return { wireActivity: _wireActivity, widgetActivity: _widgetActivity }
}

function noteActivity(linkId: string, topic: string, widgetId: string) {
  const at = Date.now()
  pendingWire.set(linkId, { topic, widgetId, at })
  pendingWidget.set(widgetId, at)
  if (activityTimer !== null) return
  const wait = ACTIVITY_FLUSH_MS - (at - lastActivityFlush)
  if (wait <= 0) flushActivity()
  else activityTimer = setTimeout(flushActivity, wait)
}

// --- Traces ----------------------------------------------------------------
//
// One propagation = one trace. `visited` holds (node, topic) keys, NOT bare node ids:
// a wire is allowed to turn one inbound event into several outbound topics, and
// keying on the node alone would deliver the first and silently drop the rest.

interface Trace {
  id: string
  visited: Set<string>
  at: number
}

/** A propagation is milliseconds of postMessage hops; this is only a leak ceiling
 *  for a wire whose iframe dies mid-flight and never answers. */
const TRACE_TTL_MS = 15_000
/** Hard cap, in case a wire forwards a high-rate stream faster than the sweep. */
const MAX_TRACES = 2_000

const traces = new Map<string, Trace>()
let _traceSeq = 0

function sweepTraces(now: number) {
  for (const [id, t] of traces) {
    if (now - t.at > TRACE_TTL_MS) traces.delete(id)
    else break // insertion-ordered by creation time: the first fresh one ends the sweep
  }
  // Oldest-first eviction if the sweep alone can't keep up.
  while (traces.size > MAX_TRACES) {
    const oldest = traces.keys().next().value
    if (oldest === undefined) break
    traces.delete(oldest)
  }
}

function newTrace(): Trace {
  const now = Date.now()
  sweepTraces(now)
  const trace: Trace = { id: `t${++_traceSeq}`, visited: new Set(), at: now }
  traces.set(trace.id, trace)
  return trace
}

// NUL as the separator, written as an ESCAPE rather than a literal byte: a raw one in
// the source makes git call this file binary (no diff, and grep goes silent on it).
// It is the one character a topic name or an id can never contain, so no widget id
// ending in a delimiter can be confused with a topic starting with one.
const SEP = '\u0000'
const widgetKey = (widgetId: string, topic: string) => `w${SEP}${widgetId}${SEP}${topic}`
const linkKey = (linkId: string, topic: string) => `l${SEP}${linkId}${SEP}${topic}`

// --- Async re-emit adoption -------------------------------------------------
//
// The sandbox tags a SYNCHRONOUS re-emit with the trace it is handling. A widget that
// re-emits after an await loses that tag, so remember (briefly) what we last handed
// each widget: an untagged emit repeating it is that same causal chain arriving late,
// and inherits the trace instead of starting a fresh one that could bounce back.
//
// DELIBERATELY SHORT. This is the one inference in the hub that can be wrong: a person
// re-picking, in widget B, the value a wire just put there is indistinguishable from
// B echoing it. Both readings cost something — absorb it and a real click does nothing,
// treat it as new and a pair of widgets that both re-emit asynchronously can ping-pong
// a constant value — so the window is cut to the timescale an echo actually lives on
// (a microtask, a frame, an awaited handler) and nowhere near the seconds a person
// needs to click twice. Whatever slips past it is caught by the rate breaker below,
// which bounds a runaway without ever dropping a plausible human action.
const RECENT_TTL_MS = 400

interface RecentDelivery {
  hash: string
  traceId: string
  at: number
}

const recent = new Map<string, Map<string, RecentDelivery>>()

function hashOf(payload: unknown): string {
  try {
    return JSON.stringify(payload ?? null)
  } catch {
    return String(payload)
  }
}

function rememberDelivery(widgetId: string, topic: string, payload: unknown, traceId: string) {
  let byTopic = recent.get(widgetId)
  if (!byTopic) {
    byTopic = new Map()
    recent.set(widgetId, byTopic)
  }
  byTopic.set(topic, { hash: hashOf(payload), traceId, at: Date.now() })
}

/** The trace an untagged emit belongs to, if it is the late echo of a delivery. */
function adoptRecent(widgetId: string, topic: string, payload: unknown): Trace | null {
  const byTopic = recent.get(widgetId)
  const memo = byTopic?.get(topic)
  if (!memo) return null
  if (Date.now() - memo.at > RECENT_TTL_MS || memo.hash !== hashOf(payload)) {
    byTopic!.delete(topic)
    return null
  }
  byTopic!.delete(topic)
  return traces.get(memo.traceId) ?? null
}

// --- Runaway breaker --------------------------------------------------------
//
// Causality makes a cycle impossible WITHIN one propagation, and the memo above closes
// the common way two propagations chain into one. What neither can see is two widgets
// that each re-emit, slowly and asynchronously, forever: every hop is a new trace and
// every trace is legitimately loop-free. So deliveries are also counted per (widget,
// topic) and capped per second.
//
// The cap is set where no wire a person drives can reach it — a symbol, a timeframe, a
// selection or a click, even fanned out across a graph, is orders of magnitude below —
// and where a feedback loop crosses it on its first free-running second.
const RATE_WINDOW_MS = 1_000
const RATE_MAX = 240

interface RateSlot {
  since: number
  count: number
  warned: boolean
}

const rate = new Map<string, RateSlot>()
/** One slot per (widget, topic) ever delivered; a session that coins topic names
 *  (`click:<name>`) shouldn't accumulate them forever. Dropping the lot only resets
 *  the counters. */
const MAX_RATE_SLOTS = 5_000

/** False when this (widget, topic) is currently flooding, and the delivery is dropped. */
function allowDelivery(widgetId: string, topic: string): boolean {
  const key = widgetKey(widgetId, topic)
  const now = Date.now()
  if (rate.size > MAX_RATE_SLOTS) rate.clear()
  let slot = rate.get(key)
  if (!slot || now - slot.since > RATE_WINDOW_MS) {
    slot = { since: now, count: 0, warned: false }
    rate.set(key, slot)
  }
  slot.count++
  if (slot.count <= RATE_MAX) return true
  if (!slot.warned) {
    slot.warned = true
    console.warn(
      `[nexow] wire feedback loop: "${topic}" hit ${RATE_MAX} deliveries/s into widget ${widgetId}; ` +
        'pausing that topic for a moment. Check for two wired widgets that each re-emit what they receive.'
    )
  }
  return false
}

// --- What each wired widget currently holds --------------------------------
//
// A wire carries STATE (the symbol, the timeframe, the selection), and state has to
// survive the receiving frame not being there at the moment it changed. That happens
// all the time: a widget on a screen outside the live budget is parked with no iframe
// (~/widgets/screenBudget), an off-workspace one has none at all, a regenerated one
// swaps its document, and at page load peers boot a few at a time (the render queue).
// Each of those used to come back showing whatever it had before, out of step with the
// widget wired to it, until someone touched the source again.
//
// So the hub remembers the last value a wire delivered into each (widget, topic), and
// replays it into every frame of that widget as the frame registers. The widget's OWN
// emits on a held topic overwrite the entry — after a person changes B, B's current
// value is what B emitted, not what the wire last handed it, and replaying the older
// one would undo their change on the next remount.
//
// Only wire-fed topics are held (the entry is created by a delivery), only while the
// wire that fed it still exists and is enabled, and never `click:*` — a click is an
// event, not state, and replaying one would perform the action again.

interface Held {
  payload: unknown
  /** The wire that set this topic — a replay is skipped once it is gone or disabled. */
  linkId: string
}

const held = new Map<string, Map<string, Held>>()
/** Per widget. A widget that coins topic names must not grow this without limit. */
const MAX_HELD_TOPICS = 32

const isEventTopic = (topic: string) => topic.startsWith('click:')

function hold(widgetId: string, topic: string, payload: unknown, linkId: string) {
  if (isEventTopic(topic)) return
  let byTopic = held.get(widgetId)
  if (!byTopic) {
    byTopic = new Map()
    held.set(widgetId, byTopic)
  }
  if (!byTopic.has(topic) && byTopic.size >= MAX_HELD_TOPICS) return
  byTopic.set(topic, { payload, linkId })
}

/** The widget changed a held topic itself: that is its current value now. */
function supersedeHeld(widgetId: string, topic: string, payload: unknown) {
  const entry = held.get(widgetId)?.get(topic)
  if (entry) entry.payload = payload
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

/** Rebuild the widget->routes / id->link indexes if the wire list changed. */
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
    // On a bidirectional wire the target widget (B) also routes back.
    if (link.bidirectional) pushRoute(routes, link.targetWidgetId, { linkId: link.id, side: 'B' })
  }
  _routesByWidget = routes
  _linksById = byId
}

/** Test hook: drop every live registration and in-flight trace. */
export function __resetWidgetBus(): void {
  bridges.clear()
  linkRuntimes.clear()
  traces.clear()
  recent.clear()
  rate.clear()
  held.clear()
  if (activityTimer !== null) clearTimeout(activityTimer)
  activityTimer = null
  lastActivityFlush = 0
  pendingWire.clear()
  pendingWidget.clear()
  _wireActivity.value = new Map()
  _widgetActivity.value = new Map()
  _indexedFrom = null
  _routesByWidget = new Map()
  _linksById = new Map()
  _watchedLink = null
  _lastDelivery.value = null
}

export function useWidgetBus() {
  const { links } = useLinks()

  /** Register one mounted frame of a widget. Returns its unregister fn; the widget id
   *  stays routable for as long as ANY of its frames is up. */
  function registerBridge(widgetId: string, deliver: Deliver): () => void {
    let set = bridges.get(widgetId)
    if (!set) {
      set = new Set()
      bridges.set(widgetId, set)
    }
    set.add(deliver)
    replayHeld(widgetId, deliver)
    return () => unregisterBridge(widgetId, deliver)
  }

  /**
   * Bring a frame that just registered up to what its wires last set (see `held`).
   *
   * Into THAT frame only — any other frame of the widget already has it — and as a
   * dead end: a replay is a restore, not a change, so it must not propagate. The trace
   * it carries already counts every wire leaving this widget on the topic as used, so a
   * widget that mirrors what it receives (synchronously, or after an await via the
   * adoption memo) re-emits into nothing instead of re-broadcasting stale state across
   * the graph every time it remounts.
   */
  function replayHeld(widgetId: string, deliver: Deliver) {
    const byTopic = held.get(widgetId)
    if (!byTopic?.size) return
    ensureIndex(links.value)
    const routes = _routesByWidget.get(widgetId) ?? []
    for (const [topic, entry] of [...byTopic]) {
      if (!_linksById.get(entry.linkId)?.enabled) {
        byTopic.delete(topic)
        continue
      }
      const trace = newTrace()
      trace.visited.add(widgetKey(widgetId, topic))
      for (const r of routes) trace.visited.add(linkKey(r.linkId, topic))
      rememberDelivery(widgetId, topic, entry.payload, trace.id)
      deliver(topic, entry.payload, trace.id)
    }
    if (!byTopic.size) held.delete(widgetId)
  }

  /** Drop one frame (pass the same `deliver`), or every frame of the widget. */
  function unregisterBridge(widgetId: string, deliver?: Deliver) {
    const set = bridges.get(widgetId)
    if (!set) return
    if (deliver) set.delete(deliver)
    else set.clear()
    if (set.size === 0) {
      bridges.delete(widgetId)
      recent.delete(widgetId)
    }
  }

  function registerLink(linkId: string, feed: Feed) {
    linkRuntimes.set(linkId, feed)
  }
  /** Drop a wire's runtime. With `feed`, only if it is still the registered one — a
   *  torn-down duplicate must not unregister the runtime that replaced it. */
  function unregisterLink(linkId: string, feed?: Feed) {
    if (feed && linkRuntimes.get(linkId) !== feed) return
    linkRuntimes.delete(linkId)
  }

  /** Post into every mounted frame of a widget. */
  function deliverToWidget(widgetId: string, topic: string, payload: unknown, traceId?: string) {
    const set = bridges.get(widgetId)
    if (!set || set.size === 0) return
    if (!allowDelivery(widgetId, topic)) return
    if (traceId) rememberDelivery(widgetId, topic, payload, traceId)
    // Snapshot: a delivery handler may mount/unmount a frame.
    for (const deliver of [...set]) deliver(topic, payload, traceId)
  }

  /** Send a value out through every wire leaving `widgetId` that this trace has not
   *  already used. This is one hop; the wire answers asynchronously via emitFromLink. */
  function route(widgetId: string, topic: string, payload: unknown, trace: Trace) {
    ensureIndex(links.value)
    const routes = _routesByWidget.get(widgetId)
    if (!routes) return
    for (const r of routes) {
      const key = linkKey(r.linkId, topic)
      if (trace.visited.has(key)) continue
      trace.visited.add(key)
      linkRuntimes.get(r.linkId)?.(r.side, topic, payload, trace.id)
    }
  }

  /**
   * A widget emitted a semantic event: route it through every enabled wire it touches.
   *
   * `traceId` is the sandbox's tag when the emit happened inside a delivery handler.
   * Untagged, it may still be a late echo (adoptRecent); failing that it is a new user
   * action and opens its own trace.
   */
  function publish(sourceWidgetId: string, topic: string, payload: unknown, traceId?: string) {
    supersedeHeld(sourceWidgetId, topic, payload)
    let trace = traceId ? traces.get(traceId) ?? null : null
    if (!trace) trace = adoptRecent(sourceWidgetId, topic, payload)
    if (!trace) {
      trace = newTrace()
      // The origin is visited, so nothing can hand this value straight back to it.
      trace.visited.add(widgetKey(sourceWidgetId, topic))
    }
    route(sourceWidgetId, topic, payload, trace)
  }

  /**
   * A Wire's connect() called toA/toB: deliver into the resolved widget AND carry the
   * value onward through that widget's other wires, so a wire graph propagates without
   * depending on the receiving widget to re-emit.
   */
  function emitFromLink(linkId: string, to: 'A' | 'B', topic: string, payload: unknown, traceId?: string) {
    ensureIndex(links.value)
    const link = _linksById.get(linkId)
    if (!link) return
    const widgetId = to === 'B' ? link.targetWidgetId : link.sourceWidgetId

    let trace = traceId ? traces.get(traceId) ?? null : null
    if (!trace) {
      // The wire ran without a trace (its iframe answered after the trace expired, or a
      // "Test it" injection). Open one that already counts this wire as used, so the
      // output cannot immediately re-enter the wire that produced it.
      trace = newTrace()
      trace.visited.add(linkKey(linkId, topic))
    }

    if (linkId === _watchedLink) {
      _lastDelivery.value = {
        topic,
        payload,
        widgetId,
        received: (bridges.get(widgetId)?.size ?? 0) > 0,
        at: Date.now()
      }
    }

    const key = widgetKey(widgetId, topic)
    if (trace.visited.has(key)) return // this propagation already fed it this topic
    trace.visited.add(key)
    // Held whether or not a frame is up right now: a widget with none is exactly the
    // one that needs this when it mounts.
    hold(widgetId, topic, payload, linkId)
    noteActivity(linkId, topic, widgetId)
    deliverToWidget(widgetId, topic, payload, trace.id)
    // Onward: the widget's value changed, so its other wires carry it too. This runs
    // whether or not that widget currently has a frame — a wire graph should mean the
    // same thing wherever you happen to be looking, and a relay widget parked in
    // another workspace (no iframe, see useWidgetsActive's mount gate) must not
    // silently sever the wires downstream of it.
    route(widgetId, topic, payload, trace)
  }

  /**
   * Feed one Wire's runtime directly, as if the widget on `from` had emitted it.
   *
   * Deliberately NOT publish(): that routes through every wire the widget touches,
   * where the test is about ONE wire. Returns false when the Wire has no running
   * iframe (disabled, no code yet, or its canvas isn't mounted), which is itself the
   * answer.
   */
  function simulateForLink(linkId: string, from: 'A' | 'B', topic: string, payload: unknown): boolean {
    const feed = linkRuntimes.get(linkId)
    if (!feed) return false
    const trace = newTrace()
    trace.visited.add(linkKey(linkId, topic))
    feed(from, topic, payload, trace.id)
    return true
  }

  /** Deliver a topic to EVERY mounted widget (they filter by their own ctx.on).
   *  Used for bot/agent signals, which aren't wire-routed: a bot's signal fans out
   *  under `bot:<id>`, and only widgets subscribed to that topic react. No trace: a
   *  signal is an inbound fact, not a hop in somebody's wire graph, and if a widget
   *  reacts by emitting, that emit is its own new propagation. */
  function broadcast(topic: string, payload: unknown) {
    for (const set of [...bridges.values()]) {
      for (const deliver of [...set]) deliver(topic, payload)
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
    lastDelivery: _lastDelivery,
    /** linkId → what that wire last delivered (throttled; see noteActivity). */
    wireActivity: _wireActivity,
    /** widgetId → when a wire last delivered into it (throttled). */
    widgetActivity: _widgetActivity
  }
}
