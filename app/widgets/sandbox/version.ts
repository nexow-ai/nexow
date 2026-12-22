// Frame identity: the sandbox document's version (bumped when the srcdoc glue changes) and
// the structural keys the runtimes use to decide when an iframe must be rebuilt.
// Re-exported by ~/widgets/sandbox.

import { canonicalTree, type WidgetFile } from '~/widgets/files'
import { linkableFiles } from '~/widgets/moduleGraph'

/** Stable per-(code, theme) string so Vue recreates the iframe on either change. */
export function hash(s: string): string {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0
  return String(h)
}

// Bump when the static sandbox document changes in a way that should rebuild
// already-mounted iframes during HMR or long-lived sessions.
// v4: CSP resource directives narrowed from wildcard https to ASSET_ORIGINS.
// v5: added ctx.image()/ctx.user, and the app's own origin to img-src for the
// image proxy behind ctx.image().
// v6: added ctx.video() and a media-src directive (previously absent entirely, so
// <video> always fell back to default-src 'none') allowing the same origins as
// img-src, for the video proxy behind ctx.video().
// v7: forward 'securitypolicyviolation' events to the Logs tab — a blocked resource
// (raw external img/video src, disallowed import(), a direct fetch()) previously
// failed with nothing to see there, since it isn't a thrown 'error' or
// 'unhandledrejection'.
// v8: added ctx.map (tileUrl()/attribution) for an in-widget Leaflet map — no CSP
// change needed, tiles load as plain <img> requests against the app's own origin,
// already allowed in img-src for ctx.image().
// v9: added ctx.data.customApi() (the 'custom_api' venue) — reuses the existing
// data:request RPC, no new message type or CSP change.
// v10: ctx.map.tileUrl() now folds in the widget's live currentTheme.dark as a
// `dark=1` query flag — the tile proxy resolves the actual light/dark upstream
// style server-side (see DARK_STYLE_VARIANT in mapTileAccess.ts), so a widget gets
// correctly-themed tiles on first render with zero extra code. No CSP change.
// v11: added ctx.room (the shared live board + realtime deliveries of a public
// widget — room:request/room:subscribe up, room:deliver down) and ctx.wallet
// (host-approved transaction proposals — wallet:request). No CSP change: both
// are pure postMessage RPCs, the host owns every credential and approval.
// v12: added ctx.data.scrape() (a SCRAPING venue, e.g. Firecrawl) — reuses the
// existing data:request RPC, no new message type or CSP change.
// v13: ctx.map's tile provider moved from MapTiler to Google Maps Platform (Map
// Tiles API) server-side — only the attribution string here changed, tileUrl()'s
// shape and the dark=1 flag are untouched, still no CSP change.
// v14: runaway-requestAnimationFrame guard — a widget loop that re-arms itself
// more than once per frame (2^n callback growth) used to freeze the whole app,
// since sandboxed srcdoc iframes share the host page's main thread. Pending rAF
// callbacks are now capped per document; the excess is dropped with a one-time
// Logs warning. No CSP or message change.
// v15: rAF parks while paused — 'data:pause' (new message, sent when the widget's
// screen is off) stops dispatching animation frames; parked callbacks replay on
// 'data:resume'. Off-screen widgets no longer burn main-thread frames drawing
// into an invisible canvas. Frame callbacks are also self-timed: a sustained
// streak of over-budget frames logs once, because the host cannot attribute a
// long task to an iframe but the iframe can time itself.
// v16: capture() skips <img>/<source> whose URL is not data:/blob:. html-to-image
// inlines media via fetch(), which connect-src 'none' always blocks for http(s) —
// including ctx.image() proxy URLs — so attempting them only spammed the console.
// v17: link interception — a click on any <a href>/<area href> is reported up as
// 'site:open' (the RAW href attribute, the link's rect, its text, and whether a
// modifier was held) instead of dying in the sandbox. Bubble phase, bails on
// defaultPrevented and on data-nexow-no-embed, so a widget's own anchor handlers
// are unaffected. No CSP change, and no new ctx surface — the widget cannot see
// what the host does with it.
// v18: connect-src is no longer 'none'. It now allows the app's OWN origin plus the
// module CDNs already trusted by script-src (see sandboxCsp for the full reasoning —
// in short, 'none' never actually blocked exfiltration, since ctx.data.http is a
// postMessage away, but it did block every legitimate use). Three things follow:
// capture() can inline proxied images and map tiles again (a screenshot of a map
// widget used to come out blank in exactly those regions); a CDN library can load its
// own runtime assets (stylesheets, wasm, workers); and WebGL/vector rendering paths —
// globe.gl, three.js, deck.gl, MapLibre over our raster tiles — become possible at
// all. The image/video/tile/streetview proxies answer with
// access-control-allow-origin, which is what makes a tile usable as a canvas texture
// rather than only as an <img>.
// v19: ctx.map grew from tileUrl()+attribution into a real map surface — 'hybrid' and
// 'traffic' styles, zoom to 22 (was 19; street level needs 20+), retina tiles via
// tileUrl(style, { scale: 2 }), maxZoom, streetViewUrl()/streetViewAt() for
// ground-level imagery, and geocode()/reverseGeocode() so a widget resolves an
// address instead of recalling coordinates from memory. streetViewAt/geocode are
// postMessage RPCs ('mapStreetViewAt'/'mapGeocode' on the existing data:request
// channel); the rest are URL builders like ctx.image(). No CSP change —
// /api/maps/streetview is on the app origin, already allowed in img-src.
// v20: ctx.map can render NON-EARTH bodies — 'moon' and 'mars' styles, proxied from
// NASA Trek's keyless WMTS (so they work with no Google key or billing at all).
// They are NOT drop-in replacements for an Earth style: the grid is EPSG:4326
// (2 columns x 1 row at level 0, so twice as wide as Mercator) and the zoom ceilings
// are shallow (Moon 8, Mars 7). A widget must pass Leaflet `crs: L.CRS.EPSG4326`
// or the map renders with wrong geometry while still looking plausible. Hence the
// new attributionFor(style)/maxZoomFor(style)/bodies members — one constant
// attribution would credit Google for a NASA lunar mosaic.
// v21: ctx.map.skyUrl(survey) — deep-sky HiPS surveys (DSS, 2MASS, AllWISE, Mellinger)
// proxied from CDS under our own origin, also keyless. Unlike every other tile source
// here it returns a survey BASE url, not a {z}/{x}/{y} template: the sky is tiled with
// HEALPix (Norder/Dir/Npix), so it belongs in a HiPS client (Aladin Lite) and cannot
// go into L.tileLayer at all.
// v22: NASA GIBS Earth-observation layers — 'earth' (MODIS true colour), 'earth-night'
// (VIIRS Black Marble), 'earth-sst', 'bluemarble'. Also keyless. The new thing they
// bring is a TIME dimension: tileUrl(style, { date: '2005-08-29' }) serves the imagery
// for that day, daily back to 2000, so the same tile is different imagery on different
// dates. Their grid is EPSG:4326 with 512px tiles and is NOT a power-of-two pyramid at
// low zoom (2x1, 3x2, 5x3, 10x5, then doubling) — hence ctx.map.isGeographic(style),
// which tells a widget it needs crs: L.CRS.EPSG4326 AND tileSize: 512.
// v23: Terminal mode (the Logs tab) — a new 'repl' boot mode plus one host->iframe
// RPC (eval:request / eval:result). A repl frame builds the SAME ctx a widget gets
// and stops: it never cleans or imports the module and never calls render(), so
// opening the Logs tab cannot double a subscription or re-run a side effect.
// Evaluation is INDIRECT eval — global scope, so the command line can neither read
// nor corrupt this document's bridge internals — wrapped in an async IIFE (top-level
// await, last-expression value, expression-then-statement fallback), with ctx
// published as a non-writable global. Results are inspected HERE and posted as a
// string: a DOM node, a function, a cycle or a huge array is either not
// structured-cloneable or not something to copy into the host heap. That inspector
// also re-bases fmt(), so every widget's console.log now prints class instances,
// Maps, functions and cycles instead of {} / undefined / [object Object]. Finally
// the inbound listener now requires e.source === parent (see the comment there).
// No CSP change: script-src already carried 'unsafe-eval'.
// v24: ctx.map.labelsUrl() + maxNativeZoomFor(style) — aerial imagery no longer
// depends on Google. Google refuses satellite tiles outright for EEA-billed projects
// (Map Tiles API restriction, 2025-07-08) while the SAME key keeps serving roadmap,
// geocoding and Street View, so 'satellite'/'hybrid' now fall back to a keyless
// provider server-side. Two consequences a widget has to know about, and both are
// invisible from inside the iframe, which is why they are ctx members rather than
// documentation: the fallback imagery is BARE (no labels), so labelsUrl() is a
// second tile layer you stack on top to rebuild a hybrid map — it answers a
// transparent no-op wherever Google's own labelled hybrid is live, so stacking it is
// always correct; and that imagery is only native to zoom 20, so maxNativeZoomFor()
// tells Leaflet to upscale past it instead of showing the provider's grey
// "Map data not yet available" placeholder. attributionFor() now credits the imagery
// provider, which is a licensing requirement rather than polish.
// v24 also bounds ctx.embed.*: a host reply that never arrives used to leave the
// widget on its "Loading embed…" placeholder for the rest of the session, which is
// indistinguishable from a slow site. See embedRequest.
// v25: the asset surface stops being image-and-video-only. ctx.audio(url) plays an
// external mp3/m4a/ogg/wav/flac — the stream proxy accepted three VIDEO types and
// 415'd every audio one, while the sandbox's own CSP hint told authors to reach for
// ctx.video(), so "add a sound / play this podcast" was unbuildable and looked like a
// bug in the widget. ctx.data.asset(url) returns a blob: URL for a BINARY file (.glb,
// .wasm, a font, a zip) that neither other path could carry: the media proxies enforce
// an image/media content-type, and ctx.data.http() decodes UTF-8, silently corrupting
// bytes. connect-src gains blob: so a loader can actually read what asset() returns.
// All three proxies now follow up to 3 redirects (was exactly 1, which a CDN chain of
// vanity host -> edge -> signed URL exceeds routinely), re-validating every hop.
// v26: added ctx.data.sheet() / ctx.data.sheetTabs() (a SPREADSHEET venue, e.g. Google
// Sheets) — reuses the existing data:request RPC, no new message type or CSP change.
// v27: form submissions are cancelled in capture phase. The frame has no allow-forms,
// so any <form> submit — including the implicit one an <input> fires on Enter — was
// blocked by the browser with only a console line to show for it: the user typed an
// entry, pressed Enter, and nothing happened. Widgets keep their own submit handlers
// (preventDefault, not stopPropagation); only the dead-end navigation is dropped.
// v28: the bridge became a CLASSIC script wrapped in an IIFE, and `init` now carries a
// linked module graph (entryUrl + optional import map) instead of a code string. Both
// changes exist for the same reason: an import map may only be registered before the
// first module load is triggered, and a MODULE bridge has already triggered one by then
// — Chrome tolerates a late map, Firefox does not. See ~/widgets/moduleGraph.
// v30: runtime metrics. The rAF watchdog's timed() wrapper now ACCUMULATES frame cost
// (it already measured it, then threw it away), a 500ms interval probes event-loop lag,
// and a PerformanceObserver counts resource loads. The host pulls a snapshot-and-reset
// delta via 'perf:request' → 'perf:result' (same request/response shape as capture) —
// the Stats tab and its background history are built on these samples. Accumulating is
// a few adds per frame; nothing is posted unless the host asks.
// v31: ctx.api — a widget can call a published widget API (its own or another
// author's) through the host, which makes the request with the viewer's real
// session. The sandbox cannot do this itself: with no allow-same-origin its
// requests reach us as `Origin: null` with no cookies, so every authenticated
// tier would refuse them. Widget code passes PARTS, never a URL, so this can
// never be aimed at an app route.
// v32: wire events carry a TRACE. bus:deliver and link:in now arrive with an opaque
// trace id, and any emit this document makes SYNCHRONOUSLY while handling one is
// tagged with it (bus:emit / link:out gain a `trace` field). That is what lets the
// host tell a bounce from an onward hop, so wiring A->B->C propagates while A<->B
// still cannot loop — see the loop-guard note in ~/composables/links/useWidgetBus.
// A tag is best-effort by construction: an emit made after an await has no delivery
// on the stack to inherit from, and the host falls back to matching what it last
// delivered. v32 also QUEUES link:in until connect() has actually registered its
// handlers — a wire's first event used to arrive while its module was still being
// imported and was dropped on the floor.
// v35: mobile embeds get a responsive safety stylesheet injected by sandboxSrcdoc().
// Existing widgets often ship desktop assumptions (fixed widths, table overflow,
// small click targets, bottom forms) because they were authored for draggable
// dashboard boxes. The mobile route is one full-phone viewer, so it gives the
// sandbox its own touch scroll surface and clamps common fixed-size content enough
// for controls to stay visible and reachable. The full-height child rule only
// targets a single wrapper child; direct-mount widgets often append header/body
// siblings, and stretching the first child pushes the body below the phone viewport.
// v36: ctx.paused / ctx.onPause — the mirror of ctx.onResume. The host already pauses an
// off-screen widget's live data and parks its animation frames, but a widget's OWN timers
// kept running with no way to know their screen was hidden, so a dashboard of six screens
// polled on all six. Additive: nothing changes for a widget that never reads them.
// v37: the APP surface — ctx.backend.call, ctx.app (me/join/members/target),
// ctx.realtime.subscribe and ctx.db.query — for a widget that ships app.json + a
// backend/ folder. Four new iframe->host messages (backend:call, app:request,
// db:query, realtime:subscribe/unsubscribe) and four replies (backend:response,
// app:response, db:response through the pending map; realtime:event fanned out to a
// per-channel handler registry that boot() resets like the room ones). The reply
// envelope is `{ ok, result | error }`: the sandbox rejects ONLY on ok:false, so an
// environmental state (nothing deployed, signed out, not a member) resolves to the
// call's empty value while a backend error reaches the widget as a rejection. The
// host owns the deployment choice and the viewer's session; the widget never names
// a deployment id, a topic or a URL. No CSP change — pure postMessage RPCs.
// v38: member realtime — ctx.realtime.publish(channel, event, payload) on a channel the
// manifest opens to members (`publish: 'members'`), and ctx.realtime.presence(channel,
// handler), the live roster of that channel. Three new iframe->host messages
// (realtime:publish through the pending map with a realtime:response reply,
// realtime:presence / realtime:unpresence fire-and-forget) and one push
// (realtime:roster). The host sends on the same private socket subscribe uses, so
// the 0166 insert policy is the gate; boot() resets the presence registry like the
// subscribe one.
// v39: ctx.embed.phone and ctx.embed.pc — host overlays for the Phone element and
// Insert PC, the way ctx.embed.web overlays a site. Additive.
// v40: ctx.scores — a mini-game's world leaderboard (submit/board/top/me) plus
// ctx.scores.render(el), a themed board drawn in the frame. One new iframe->host
// message (scores:request, answered by scores:response through the pending map);
// the host names the game. No CSP change: avatars load from the storage origin
// img-src already allows, and fall back to initials when blocked.
// v41: ctx.glance.set(payload) / ctx.glance.clear() — the summary the native home
// screen widgets draw. One new iframe->host message (glance:request, answered by
// glance:response through the pending map). Additive, no CSP change.
// v42: a wire delivery that arrives before the widget has subscribed is PARKED, not
// dropped. The host registers a frame on 'ready' — before init — and replays the value
// its wires last carried (see heldFor in ~/composables/links/useWidgetBus), and render()
// only reaches its ctx.on() after an async import (often after an awaited fetch too). So
// every boot had a gap in which a delivery found no handler and vanished: a widget slid
// back into the live budget, regenerated, or simply booting a beat after its peer came
// up NOT showing the symbol its wire had set. The latest value per topic is held until
// the first ctx.on() for that topic (replayed on a microtask, so every handler render()
// registers in the same pass gets it) or until shortly after boot settles. Additive.
// v43: ctx.embed.file(path) — the host's file viewer (image, video, audio, PDF, Word,
// Excel) over the widget, for one of the widget's own uploaded files (a pointer under
// assets/, see ~/widgets/assets). Same embed:request/response pair as the others; the
// host resolves the path in the widget's tree. Additive, no CSP change.
// v44: ctx.files — the widget's own uploaded files: list/url/read/pick/save/remove/open,
// onChange and onDrop. One new iframe->host message (files:request, answered by
// files:response through the pending map) and two host->iframe pushes (files:changed,
// files:dropped). Bytes cross as transferred ArrayBuffers, never base64; a URL the frame
// can't load (privacy mode keeps files on the device as blob: URLs of the HOST's origin)
// arrives as bytes and becomes a blob: URL made HERE. pick() opens this frame's own file
// input — a host picker can't ride the frame's click (Safari). No CSP change: storage
// URLs are already in img-src/media-src, and blob: is allowed.
// v46: additive ctx.persistence.flush/status local durability acknowledgments.
// v47: added ctx.data.calendar()/calendarBusy() (Google Calendar) and ctx.data.mail()/
// mailThread() (Gmail) — read-only, reuse the data:request RPC; no CSP change.
// v48: added ctx.data.chats()/chatMessages() (WhatsApp) — read-only, same RPC; no CSP change.
// v49: ctx.files.download(name, data, { type }) — saves a file on the viewer's device,
// owner or not, through the host (files:request 'download'); a click on
// <a download href="blob:|data:"> is routed to it. The frame still has no
// allow-downloads. No CSP change.
// v50: 'frame:hold' / 'frame:release' — a widget mounted ahead of being seen (the
// vertical feed's next slides) loads its data but parks its animation frames, runs a
// repeating timer at most once a second, keeps quiet (media and AudioContext wait) and
// defers scrollIntoView()/focus(), which would scroll the HOST page to the frame.
// The widget is not told: ctx.paused stays false and no onPause/onResume fires, so the
// release does not trigger a refetch. No CSP change.
// v53: the render audit counts text set under 11px (tinyText). No CSP change.
// v54: ctx.theme.skeleton — Themes → Loader "Static" stills .nx-skeleton
// (data-nexow-skeleton on the root). No CSP change.
// v55: ctx.files.content(path) — the host parses a widget's file into JSON (sheet rows,
// text), which the File widget emits on `file` for its wires. No CSP change.
// v56: ctx.data.venueSend()/mcpTools()/mcpCall() (GitHub) — same data:request RPC; the host
// asks the user before anything that changes data. No CSP change.
export const SANDBOX_VERSION = 'sandbox-v56'

/** Structural iframe key: changes only when the widget code or the light/dark
 *  mode changes — those need a fresh document. The resolved theme COLORS are
 *  deliberately NOT part of the key: a recolor is pushed into the live iframe via
 *  the 'theme:update' message (delivered to ctx.onThemeChange) instead of tearing
 *  the iframe down, re-importing the module and re-subscribing every data stream.
 *  Light/dark stays structural so a mode toggle re-skins even widgets that don't
 *  subscribe to theme changes. The sandbox version is structural too: changing the
 *  srcdoc glue must recreate already-mounted iframes even when widget code is the
 *  same. */
export function frameKey(files: readonly WidgetFile[], dark: boolean): string {
  // The WHOLE TREE, not the entry file. Keying on the entry alone would leave a running
  // frame on the old build after an edit to lib/utils.js — stale code with no symptom,
  // which is the worst kind. canonicalTree() is entry-first and path-sorted, and for a
  // single-file widget it IS the bare source, so existing frame identity is unchanged
  // apart from the version prefix.
  //
  // DOCUMENTATION IS EXCLUDED, for the same reason linkWidgetFiles excludes it: a `.md`
  // file never reaches the document, so two trees that differ only in their README
  // produce byte-identical frames. Keying on it would throw away a running widget — its
  // boot, its data subscriptions, its in-memory state — every time the builder updated
  // the README, which it now does on every build.
  const canon = canonicalTree(linkableFiles(files))
  // Include length alongside the 32-bit hash: two distinct bodies that collide on
  // hash() alone would otherwise share a key and skip a needed iframe rebuild.
  // Length + hash makes an accidental collision vanishingly unlikely.
  return `${SANDBOX_VERSION}:${dark ? 'd' : 'l'}:${canon.length}.${hash(canon)}`
}

/** Structural key for a Terminal (mode:'repl') frame. Nothing about the widget's
 *  CODE belongs in it — a repl frame never imports the module — and neither does
 *  light/dark, since the frame has no visible surface and takes 'theme:update'
 *  live. Only the sandbox version (changed glue must rebuild mounted frames), the
 *  widget it is scoped to (switching widgets must not carry over the previous
 *  ctx or the scratch globals a session accumulated), and a restart counter,
 *  which is the escape hatch for a wedged session — a typed `while(true)` can
 *  only be recovered by throwing the document away. */
export function replFrameKey(widgetId: string, restart: number): string {
  return `${SANDBOX_VERSION}:repl:${widgetId}:${restart}`
}
