# Wires

A **wire** makes one widget react to another: pick a symbol in a ticker list and
the chart next to it loads that symbol. In the product it is a tab on the widget
editor; in the code every identifier still says `link*` (`useLinks`, `linkDb`,
`LinksTab*`, `/api/links/*`, the sandbox's `mode: 'link'`). That split is
deliberate — "link" already means hyperlink elsewhere in the app — so **grep for
`link`, not for `wire`**.

## The pieces

| Piece | Where | What it is |
| --- | --- | --- |
| The record | `app/widgets/db/linkDb.ts` | Two widget ids, a direction, enabled, and a version history of generated code. One record per widget PAIR (`useLinks.create` upserts). |
| The glue | AI-generated, `app/codegen/linkContract.ts` | An ES module exporting `connect(ctx)` with `fromA` / `toB` / `fromB` / `toA`. No DOM, no network, no data. |
| The runtime | `app/components/links/LinksRuntime.vue` | One hidden sandboxed iframe per wire, running that module in `mode: 'link'`. |
| The host | `app/components/links/LinksHost.vue` | Mounts those runtimes. One canvas per screen per workspace renders this tag, so the instances **elect a single owner** — a wire must have exactly one runtime. |
| The hub | `app/composables/links/useWidgetBus.ts` | Module-level routing. Reads the reactive wire list, holds the live frame callbacks, decides where an event goes. |
| The widget seam | `app/composables/widgets/useWidgetBridge.ts` | Turns a widget's `ctx.emit` into a `publish`, and a delivery into `ctx.on`. |

## One event, end to end

```
widget A  ctx.emit('symbol','BTC')
   │  postMessage  bus:emit  { topic, payload, trace }
   ▼
useWidgetBridge ──► bus.publish(A, 'symbol', 'BTC', trace)
   │
   ▼  for every enabled wire leaving A that this trace has not used
LinksRuntime.feed ──► postMessage  link:in { from:'A', topic, payload, trace }
   │
   ▼  the wire's connect() maps it and calls ctx.toB(...)
LinksRuntime ◄── postMessage  link:out { to:'B', topic, payload, trace }
   │
   ▼
bus.emitFromLink ─┬─► deliver into every mounted frame of B   (bus:deliver)
                  └─► route onward through B's other wires    (same trace)
```

The last line is the part people trip over when reading the code: **the host
walks the graph itself.** A widget that is handed a value does not have to
re-emit it for the next wire to fire — and shouldn't, since the codegen contract
tells widgets to emit on user actions only.

## Why not just suppress echoes

The hub used to compare values: remember what was last delivered to a widget,
and drop that widget's next emit of the same topic and value. It broke the A↔B
mirror loop, and broke everything else with it, because a bounce and an onward
hop look identical to it:

* `A → B → C` stopped at B.
* A hub (`A↔B`, `A↔C`) never carried a pick in B across to C.
* Re-picking, in B, the value a wire had just put there did nothing.

So the guard is **causal** instead. One user action opens a *trace*; every hop it
causes carries that trace's id, and the trace remembers the `(node, topic)` pairs
it has already passed through and never enters one twice. A bounce is impossible
(the wire it came from is already visited), a chain still propagates (the next
wire isn't), and values are never compared — so a wire may emit two topics from
one input, and re-picking the value you already have still works.

Keyed on `(node, topic)`, not on the node: a wire is allowed to turn one inbound
event into several outbound ones, and keying on the node alone would deliver the
first and eat the rest.

### Carrying the trace

The trace id crosses into the sandboxes. `bus:deliver` and `link:in` arrive with
it; while a handler for one is running, anything that document emits is tagged
with it (`SANDBOX_VERSION` v32). That covers a synchronous re-emit exactly.

Two fallbacks cover what a tag can't reach:

* **A late echo.** A widget that re-emits after an `await` has no delivery on the
  stack to inherit from. The host briefly remembers what it last delivered to
  each widget and *adopts* that trace for a matching untagged emit. Deliberately
  a short window (`RECENT_TTL_MS`): this is the one inference here that can be
  wrong — a person re-picking the value a wire just set is indistinguishable
  from an echo — so it is cut to the timescale an echo actually lives on, and
  nowhere near the seconds a person needs to click twice.
* **A runaway.** Two widgets that each re-emit slowly and asynchronously make a
  new, legitimately loop-free trace on every hop, which causality cannot see. So
  deliveries are also counted per `(widget, topic)` and capped per second
  (`RATE_MAX`), far above anything a person can drive, with one console warning.

## Registration rules

* **A widget id maps to a SET of frames.** The same widget legitimately runs in
  more than one place at once (its canvas box, the Stats tab's live preview), so
  every mounted frame receives, and a frame is unregistered by identity. A single
  slot meant the second mount stole the wire and the first unmount killed it for
  both.
* **A wire maps to exactly ONE runtime** — two would double every forward. The
  election in `LinksHost` is what guarantees that; the identity check on
  `unregisterLink` is the backstop for an ownership hand-over, which mounts the
  replacement before the outgoing runtime tears down.
* **Nothing is dropped while a wire boots.** `LinksRuntime` registers with the hub
  at setup and queues until its iframe handshakes; the sandbox queues again until
  `connect()` has registered its handlers. The event that most needs to survive
  is the first one, fired by someone going straight from generating a wire to
  trying it.

## A wire carries state, so it survives a missing frame

A wire's value has to outlive the receiving frame not being there when it changed: a
widget on a parked screen or another workspace has no iframe, a regenerated one swaps
its document, and at page load peers boot a few at a time. Two halves cover that:

* **The hub holds the last value per (widget, topic)** that a wire delivered, and
  replays it into each frame as it registers — into that frame only, and as a dead end
  (its trace already counts every outgoing wire as used, so a remount never
  re-broadcasts stale state across the graph). The widget's own emit on a held topic
  overwrites the entry, so a remount never undoes a change made in the receiving
  widget. `click:*` topics are never held (replaying one would repeat the action), and
  an entry is dropped once its wire is disabled or deleted.
* **The sandbox parks a delivery that finds no `ctx.on` handler yet** (`SANDBOX_VERSION`
  v42). The host registers a frame on `'ready'`, before init and before `render()` has
  subscribed, so every boot used to drop whatever arrived in that gap. The latest value
  per topic is replayed on the first subscription, or dropped a few seconds after boot.

## What a wire looks like

The canvas draws every wire whose two ends are on the screen (`DashboardLinkLines`,
geometry from `app/widgets/wireLines.ts`), and each part of the drawing means something:

* **Where it runs.** A line goes from one box's edge to the other's, behind the boxes.
  It used to run centre to centre, which left almost all of it hidden and its two
  ends under the boxes.
* **Which way it sends.** There is an arrowhead at each end the wire delivers into.
  The direction comes from the wire's own code (`ctx.fromA` / `ctx.toB` mean A → B,
  `ctx.fromB` / `ctx.toA` mean B → A). Code that names topics with expressions falls
  back to the wire's two-way setting. A wire with no code yet is dashed, faint and
  has no arrowheads: it carries nothing either way.
* **When it carries.** Each delivery sends a dot along the line toward the widget it
  landed in. It runs once and is keyed by delivery, so an idle canvas never animates,
  and switching to a screen doesn't replay old traffic.
* **Neighbours get a seam.** An auto-arranged screen (Auto layout, a Copilot-composed
  screen) tiles boxes edge to edge, so there is no gap between neighbours to draw a
  line in. For boxes side by side or stacked, the wire becomes a badge on their shared
  border instead. It sits a third of the way along the border, because the middle is
  where the resize grip and the link port are. It carries a chevron for each way the
  wire sends and rings on each delivery. Badges paint above tiled boxes and under
  floating windows and a maximized box (`CANVAS_BOX_Z`), because half of each badge
  lies over each neighbour. Boxes that overlap, or only meet at a corner, draw nothing.
* **On a phone**, or any canvas under the minimum widget width, boxes reflow into a
  stack. Wires are drawn from the stack's rects (`reflowRects`), the same ones the
  boxes use, so stacked neighbours get seams in the 12px gaps. A hidden widget draws
  no wire: it keeps its slot but shows nothing to point at.

A wire with only one end on this screen has no line. Its local widget carries an edge
badge naming the other end and jumping to its screen instead.

The Copilot's wiring steps (`link_widgets`, `list_links`) say what happened in the
user's language on a line under the step card. Examples are "Wired Watchlist → Chart ·
“Symbol relay”", "Rewired …" when the pair already had a wire, a plain failure line,
and a count of wires with how many carry nothing. The result text in the expanded card
is what the model read: English, with ids. It stays that way, because the model writes
its reply from it.

## What a wire cannot do

* **Reach a widget that has no sandbox right now.** Off-workspace widgets have no
  iframe at all (`useWidgetsActive`'s mount gate), so nothing can be delivered to one
  until you switch to it — at which point it receives the held value (above). The picker labels that group. Off-*screen* widgets of the
  visible workspace stay mounted and do receive only while their screen fits the live
  budget (`app/widgets/screenBudget.ts`: the screens shown most recently, then the
  neighbours of the one on display); a screen outside it is parked the same way an
  off-workspace one is, and catches up when it is slid to.
* **Work between widgets that don't speak the bus.** A wire between two widgets
  that never call `ctx.emit` / `ctx.on` generates fine and then does nothing, with
  no error anywhere. The wire editor checks both endpoints per direction and says
  which widget needs which half — and, once the wire has code, checks topic NAMES
  too (`app/widgets/busTopics.ts`): a wire waiting for `symbol` from a widget that
  only emits `ticker` is correct code that will never fire. Both checks read every
  frontend file (`scannableCode`), never `version.code` — that is the entry module
  alone, and a multi-file widget's bus calls usually live in a sub-module. The
  generator gets the same view of each endpoint (`wireSource`: the whole tree, or
  just the code around each bus call when the tree is large).

## Verifying a change to any of this

`node scripts/wire-harness.mjs` builds the real sandbox document and the real hub,
plays the widget- and wire-runtime roles in a real Chrome, and reports one line per
scenario — chains, hubs, loop safety, multi-frame delivery, the boot-gap event. No dev
server, no account, no AI spend. Run it alongside
`test/composables/useWidgetBus.test.ts`, which covers the routing algebra directly:
the seam the harness exists for (a `srcdoc` sandbox, a `data:` module URL, real
postMessage ordering, the trace tag riding through both) does not exist under
happy-dom, and every bug listed above is invisible without it.

## Debugging one

0. **Look.** Each delivery runs a dot along the wire's line (or rings its seam badge).
   A wired widget's port (the diamond on its bottom edge) stays visible and pings each
   time a wire delivers into it. Each row in the Wires tab shows the topic it last
   carried and how long ago. All three read `useWireActivity`, which is throttled to at
   most 4 reactive writes a second whatever the traffic. A line with no arrowhead
   pointing at the widget you expected means the wire's code doesn't send that way.
1. **"Test it"** (`LinksTestBar`) feeds the wire's own runtime and reports what
   came out: not running / forwarded nothing / delivered / delivered but the
   target isn't mounted. That last one is a *working* wire.
2. **The Logs tab** on the wire shows its iframe's console and runtime errors —
   the frame is hidden, so this is the only way to see them.
3. **The endpoint advisories** at the top of the wire editor name the widget that
   isn't emitting or isn't reacting.

## Events from a widget's backend

An app widget's backend (see [widget-apps.md](./widget-apps.md)) emits onto the same bus
with `ctx.emit(topic, payload)`: the row lands in `widget_app_signals`, the client bridge
broadcasts the topic **verbatim**, and any widget on the owner's canvas receives it through
`ctx.on(topic)` exactly as a wired peer's event. Converted bots and agents keep their old
topics (`bot:<id>`, `agent:<id>`), so monitor widgets built before the migration keep
working; new apps should name topics `app:<slug>:<event>`.
