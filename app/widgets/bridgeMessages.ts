// The host<->sandbox postMessage boundary is the single seam where untrusted,
// AI-generated widget code reaches BYOK-keyed provider/IndexedDB calls. This types
// the inbound (iframe -> host) messages a WIDGET sends as a discriminated union
// and validates them at the dispatch seam, so a malformed or foreign message is
// rejected instead of being cast straight through with `as`. (Link-mode iframes
// speak a different small protocol handled in LinksRuntime.) (SCALABILITY #42)

import type { DataParams } from '~/connections/contract'

export type BridgeMessage =
  | { type: 'contextmenu'; x: unknown; y: unknown }
  // A link was clicked inside the widget. Carries the RAW href attribute (never the
  // browser-resolved one — see the interception block in sandbox.ts), the link's
  // iframe-local rect so the host can animate out of it, and `alt` for the
  // modifier-click escape hatch. Fire-and-forget: the outcome is host chrome the
  // widget cannot see, so there is no response message.
  | { type: 'site:open'; href: unknown; text?: unknown; x: unknown; y: unknown; w: unknown; h: unknown; alt?: unknown }
  | { type: 'focus' }
  | { type: 'keydown'; key: unknown; code?: unknown; altKey?: unknown; shiftKey?: unknown; metaKey?: unknown; ctrlKey?: unknown }
  | { type: 'log'; level?: unknown; message?: unknown }
  | { type: 'error'; message?: unknown }
  | { type: 'ready' }
  // The widget module's render() settled — successfully, or into showError(). Sent
  // once per document, right after boot(), so the host can drop the loading
  // indicator it put over a still-blank sandbox.
  | { type: 'boot:done' }
  // `trace` is the delivery this emit happened inside, echoed back so the host can
  // continue that propagation rather than opening a new one (see useWidgetBus).
  // Absent/'' when the widget emitted on its own.
  | { type: 'bus:emit'; topic: unknown; payload?: unknown; trace?: unknown }
  | { type: 'state:set'; state?: unknown }
  | { type: 'persistence:request'; reqId: unknown; method: unknown }
  | { type: 'embed:request'; reqId: unknown; method: unknown; params?: unknown }
  | { type: 'data:request'; reqId: unknown; method: unknown; params?: unknown }
  // ctx.store — durable per-widget key/value items (put/get/list/delete).
  | { type: 'store:request'; reqId: unknown; method: unknown; key?: unknown; value?: unknown }
  // ctx.files — the widget's own uploaded files (list/url/read/add/save/remove/open/dropTarget).
  // `params` may carry File/Blob objects (structured-cloned): the host validates them.
  | { type: 'files:request'; reqId: unknown; method: unknown; params?: unknown }
  // ctx.glance — the summary the native home screen widgets draw (set/clear).
  | { type: 'glance:request'; reqId: unknown; method: unknown; payload?: unknown }
  // ctx.usage — cross-player data for a PUBLISHED widget (record/list).
  | { type: 'usage:request'; reqId: unknown; method: unknown; params?: unknown }
  // ctx.scores — a mini-game's world leaderboard (submit/board).
  | { type: 'scores:request'; reqId: unknown; method: unknown; params?: unknown }
  // ctx.api — call a published widget API (get/post/self/selfPost/info). The
  // widget sends PATH PARTS, never a URL: the host builds the address, so this
  // channel cannot be aimed at an app route and called with the viewer's session.
  | { type: 'api:request'; reqId: unknown; method: unknown; params?: unknown }
  // ctx.room — the audience-scoped shared board of a PUBLIC widget
  // (info/get/list/put/delete/send/members).
  | { type: 'room:request'; reqId: unknown; method: unknown; params?: unknown }
  // Fired once when the widget registers its first room handler
  // (on/onChange/onMembers) — the host joins the realtime room and starts
  // pushing 'room:deliver' messages down.
  | { type: 'room:subscribe' }
  | { type: 'room:unsubscribe' }
  // ctx.wallet — viewer wallet address (one-time consent) and transaction
  // proposals (each one host-approved in a modal the widget cannot render).
  | { type: 'wallet:request'; reqId: unknown; method: unknown; params?: unknown }
  // ctx.backend.call — invoke one named route of the widget's OWN deployed
  // backend. The widget names the ROUTE, never a deployment id or a URL: the
  // host decides which deployment this copy targets (the author's canonical one
  // or the viewer's own) and calls /api/widgets/apps/call with the viewer's
  // session, so this channel cannot be aimed at another app or another route.
  | { type: 'backend:call'; reqId: unknown; name: unknown; input?: unknown }
  // ctx.app — the app's membership surface (me/join/members/target). `join` is
  // consent-gated in host chrome like a room join; `target` is answered locally.
  | { type: 'app:request'; reqId: unknown; method: unknown; params?: unknown }
  // ctx.db.query — a bounded READ of one app collection. The host runs it as an
  // RLS-gated select through the viewer's own Supabase client (no Nitro route,
  // no token): the collection's `read` policy decides what comes back, and the
  // query DSL is validated here before any request leaves.
  | { type: 'db:query'; reqId: unknown; collection: unknown; q?: unknown }
  // ctx.realtime.subscribe — sent once when the widget registers its FIRST
  // handler for a channel; the host acquires the private per-channel topic and
  // starts pushing 'realtime:event' messages down. The mirror fires when the
  // LAST handler of that channel is removed.
  | { type: 'realtime:subscribe'; channel: unknown }
  | { type: 'realtime:unsubscribe'; channel: unknown }
  // ctx.realtime.publish — a member's own event on a channel the manifest opens
  // to members. Answered with 'realtime:response' through the pending map: true
  // when sent, false when it did not apply, a rejection for a bad name/payload.
  | { type: 'realtime:publish'; reqId: unknown; channel: unknown; event: unknown; payload?: unknown }
  // ctx.realtime.presence — the FIRST roster handler on a channel asks the host
  // to present this viewer and push 'realtime:roster' updates; the mirror fires
  // when the LAST one is removed.
  | { type: 'realtime:presence'; channel: unknown }
  | { type: 'realtime:unpresence'; channel: unknown }
  | { type: 'data:subscribe'; subId: unknown; params: DataParams }
  | { type: 'data:unsubscribe'; subId: unknown }
  // Reply to a host 'capture:request': the widget rasterized its own #root to a PNG
  // (it can't be read from here — opaque-origin sandbox). Carries the data URL or an
  // error. Used by the "Download image" widget/group action.
  | { type: 'capture:result'; reqId: unknown; dataUrl?: unknown; width?: unknown; height?: unknown; error?: unknown }
  // Reply to a host 'eval:request': the Terminal (a mode:'repl' frame) ran one
  // command against its own ctx. `value` is ALWAYS a pre-rendered string — the
  // sandbox inspects the result itself, because a real value (DOM node, function,
  // cycle, 50 MB array) is either not structured-cloneable or not something to
  // deep-copy into the host heap. `ok:false` means it threw.
  | { type: 'eval:result'; reqId: unknown; ok?: unknown; kind?: unknown; value?: unknown }
  // Reply to a host 'perf:request': a snapshot-and-reset delta of the sandbox's
  // self-measured runtime metrics (frame cost, loop lag, DOM/state footprint) —
  // the Stats tab's raw material. Host-side network counters are merged in by the
  // bridge; the sandbox never sees those.
  | { type: 'perf:result'; reqId: unknown; sample?: unknown }
  | { type: 'actions:result'; reqId: unknown; result?: unknown; error?: unknown }

export type BridgeMessageType = BridgeMessage['type']

const KNOWN_TYPES: ReadonlySet<string> = new Set<BridgeMessageType>([
  'contextmenu',
  'site:open',
  'focus',
  'keydown',
  'log',
  'error',
  'ready',
  'boot:done',
  'bus:emit',
  'state:set',
  'persistence:request',
  'embed:request',
  'data:request',
  'store:request',
  'files:request',
  'glance:request',
  'usage:request',
  'scores:request',
  'api:request',
  'room:request',
  'room:subscribe',
  'room:unsubscribe',
  'wallet:request',
  'backend:call',
  'app:request',
  'db:query',
  'realtime:subscribe',
  'realtime:unsubscribe',
  'realtime:publish',
  'realtime:presence',
  'realtime:unpresence',
  'data:subscribe',
  'data:unsubscribe',
  'capture:result',
  'eval:result',
  'perf:result',
  'actions:result'
])

/**
 * Validate an inbound postMessage payload: it must carry the `__nexow` marker and
 * a known message type. Returns the narrowed message, or null to reject (foreign
 * origin, replay, or a type the host doesn't handle). Cheap and hand-rolled — no
 * schema library in the hot postMessage path.
 */
export function parseBridgeMessage(data: unknown): BridgeMessage | null {
  if (!data || typeof data !== 'object') return null
  const m = data as Record<string, unknown>
  if (m.__nexow !== true || typeof m.type !== 'string' || !KNOWN_TYPES.has(m.type)) return null
  return m as unknown as BridgeMessage
}
