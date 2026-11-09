// Best-effort static read of a widget's generated code to surface the data
// sources it references WITHOUT (or before) running it:
//   - venue ids named explicitly via `provider: '…'` in ctx.data.* calls,
//   - public API hosts read through the keyless ctx.data.http()/ctx.data.asset()
//     proxy — the half of a widget's wiring that has no venue behind it at all, and
//   - any custom, non-standard network fetch the widget does itself (i.e. outside
//     the connection bridge — a raw fetch/WebSocket/EventSource).
//
// This is a display heuristic, not a security boundary: the sandbox CSP
// (connect-src allows only our own origin + the module CDNs) is what actually gates a
// widget's egress to a third-party host. A custom fetch is
// surfaced here so the user sees "this widget pulls its own data" alongside the
// standard connections, exactly the way the connections popover presents it.

/**
 * A public endpoint the widget reads through `ctx.data.http()` / `ctx.data.asset()`.
 *
 * This is the keyless half of a widget's wiring and, until it was scanned for, the
 * INVISIBLE half: there is no venue, no connection row and no adapter behind it, so a
 * widget living entirely off `https://api.frankfurter.app` reported no data sources at
 * all — the Wires tab said "nothing wired up" about a widget whose only job was to
 * fetch. A host is wiring in the sense that matters to the person reading the tab.
 */
export interface ScannedOpenApi {
  /** Hostname, lowercased, `www.` kept as written (`api.frankfurter.app`). */
  host: string
  /** The first URL literal seen for that host — the detail behind the row. */
  url: string
}

export interface ScannedConnections {
  /** Venue ids named explicitly via a `provider: '…'` literal. */
  venueIds: string[]
  /** Public API hosts read through the keyless `ctx.data.http()` / `ctx.data.asset()`
   *  proxy. Empty when the widget only talks to connected venues. */
  openApis: ScannedOpenApi[]
  /** Present when the widget fetches data itself, outside the connection bridge. */
  custom: { hosts: string[] } | null
}

// Module CDNs: a widget importing a library from one of these is loading CODE, not
// fetching DATA, so their hosts are ignored when attributing a custom data source.
const MODULE_CDN_HOSTS = new Set([
  'esm.sh',
  'cdn.jsdelivr.net',
  'jsdelivr.net',
  'unpkg.com',
  'cdn.skypack.dev',
  'ga.jspm.io',
  'esm.run'
])

// A network primitive the widget calls directly (not through ctx.data). `import(`
// is deliberately excluded — that's a module load, covered by MODULE_CDN_HOSTS.
const NETWORK_PRIMITIVE = /\b(?:fetch|WebSocket|EventSource|XMLHttpRequest)\s*\(/

// The keyless proxy calls: `ctx.data.http({ url })` reads a public JSON/text endpoint,
// `ctx.data.asset({ url })` reads public BYTES. Both go out through our own server, so
// unlike the primitives above they WORK — they are the sanctioned way to read an API
// the connector registry doesn't cover, and the thing most "public API" widgets are
// built on.
const OPEN_HTTP_CALL = /\bctx\s*\.\s*data\s*\.\s*(?:http|asset)\s*\(/

// A URL literal anywhere in the module. Matched loosely (host + optional path) because
// the URL a widget passes to ctx.data.http is routinely assembled — a base const up
// top, a template literal with the symbol interpolated in — so tying the scan to the
// call's own argument list would see almost none of them.
const URL_LITERAL = /https?:\/\/([\w.-]+)(\/[^\s"'`)\\]*)?/g

/** How many distinct public hosts one widget may report. A row per host is a display
 *  aid; a widget cycling through fifty of them should not turn the tab into a log. */
const MAX_OPEN_APIS = 12

/**
 * Strip line and block comments from `code`, leaving string/template literals
 * untouched (their content — including any double-slash in a URL — is exactly
 * what several detectors below need to see).
 *
 * WHY THIS EXISTS: the system prompt tells the model, in effect, "NEVER write
 * L.tileLayer('https://tile.openstreetmap.org/...')" — and a model that takes
 * that instruction to heart commonly echoes it back as an explanatory
 * "don't do X" comment right next to the CORRECT code. Before this, every
 * detector below ran its regex over the raw source text, so that comment alone
 * tripped a false "the code does X" finding on code that never actually did —
 * wasting a billed repair turn, and (per lintWidgetCode's accept-only-if-
 * improved logic) occasionally letting a model "fix" an already-correct widget
 * into a worse one chasing a phantom complaint.
 *
 * A small hand-written scanner, not a regex, specifically so it can track
 * whether it's inside a string and skip over comment-looking sequences there —
 * a naive regex strip would corrupt (or misfire inside) any string literal
 * containing a double-slash, which every https:// URL these detectors are
 * built to find does.
 */
/**
 * Every scan below is a pure function of the source string, and every one of them runs
 * for every widget BOX on every mount — the header's connection icons, the usage and
 * public badges — over the whole source each time. Measured on a cold screen switch, the
 * scans and the comment stripper were among the hottest functions of the mount. A widget's
 * code is immutable per version, so the answers are cached by the source itself: a bounded
 * map (the last few dozen distinct sources), which re-mounts, screen switches and the
 * boot's second screen hit every time.
 */
const MEMO_CAP = 96
function memoByCode<T>(fn: (code: string) => T): (code: string | null | undefined) => T {
  const cache = new Map<string, T>()
  return (code: string | null | undefined): T => {
    // A new box has no source yet. Empty, null, and undefined all scan to the
    // same empty answer, and the header badges ask on every mount — skipping the
    // cache for a falsy source recomputed that answer every time.
    const key = code ?? ''
    if (cache.has(key)) return cache.get(key) as T
    const out = fn(key)
    if (cache.size >= MEMO_CAP) cache.delete(cache.keys().next().value as string)
    cache.set(key, out)
    return out
  }
}

/** Exported for the backend lint (app/codegen/backendLint.ts), which scans server-side modules with the same comment-blind eye. */
export const stripComments = memoByCode(stripCommentsUncached)
function stripCommentsUncached(code: string): string {
  let out = ''
  let i = 0
  const n = code.length
  while (i < n) {
    const c = code[i]!
    const next = code[i + 1]
    if (c === '"' || c === "'" || c === '`') {
      const quote = c
      out += c
      i++
      while (i < n && code[i] !== quote) {
        if (code[i] === '\\' && i + 1 < n) {
          out += code[i]! + code[i + 1]!
          i += 2
          continue
        }
        out += code[i]!
        i++
      }
      if (i < n) {
        out += code[i]!
        i++
      }
      continue
    }
    if (c === '/' && next === '/') {
      while (i < n && code[i] !== '\n') i++
      continue
    }
    if (c === '/' && next === '*') {
      i += 2
      while (i < n && !(code[i] === '*' && code[i + 1] === '/')) i++
      i += 2
      out += ' ' // keep tokens on either side of the comment from merging
      continue
    }
    out += c
    i++
  }
  return out
}

// Hosts already allowed in the sandbox's img-src AND media-src (see ASSET_ORIGINS
// in app/widgets/sandbox.ts — both directives share the same CDN allowlist) — an
// <img> or <video> pointing straight at one of these actually loads, so flagging it
// would be a false positive. Not imported from sandbox.ts (that module is
// DOM-adjacent, this one stays pure): keep in sync by hand if the CSP allowlist
// changes. Used by both the image and video raw-src detectors below, so the two
// can't drift apart the way two independently-authored lists eventually would.
const ASSET_ALLOWED_HOSTS = new Set([
  'esm.sh',
  'cdn.jsdelivr.net',
  'unpkg.com',
  'cdn.skypack.dev',
  'ga.jspm.io',
  'esm.run',
  'cdn.esm.sh',
  'fonts.gstatic.com'
])

// `import { html, ... } from 'https://esm.sh/preact…'` (or react, or preact/compat) —
// the specifier has to mention preact/react and NOT htm, and the named import list has
// to contain a bare `html`.
const HTML_FROM_PREACT_RE =
  /import\s*\{[^}]*\bhtml\b[^}]*\}\s*from\s*["'`](?![^"'`]*\bhtm\b)[^"'`]*\b(?:preact|react)\b[^"'`]*["'`]/g

// A stylesheet href pointing at an explicit `.css` file, in either the attribute or
// the `el.href =` property form. Scoped to the extension on purpose: an `href` alone
// is usually an ordinary link, which is not a resource load and not blocked.
const STYLESHEET_HREF_RE = /\bhref\s*=\s*["'`](https?:\/\/([\w.-]+)[^"'`]*\.css(?:[?#][^"'`]*)?)["'`]/gi

// `@import 'https://…'` / `@import url(https://…)` inside an injected <style> block.
const IMPORT_RULE_RE = /@import\s+(?:url\(\s*)?["']?https?:\/\/([\w.-]+)/gi

// A literal external URL assigned straight to a `src` — `<img src="https://...">`
// or `el.src = 'https://...'`. Deliberately misses a DYNAMIC source (a template
// expression, a variable, a ctx.image(...)/ctx.video(...) call): those are either
// already safe or unknowable statically, so only the guaranteed-broken literal
// case is flagged.
const RAW_IMAGE_SRC_RE = /(?:\bsrc\s*=\s*|\.src\s*=\s*)["'`](https?:\/\/([\w.-]+)[^"'`]*)["'`]/g

// Same shape as RAW_IMAGE_SRC_RE, scoped to a <video>/<audio>/<source> tag's src
// attribute or a videoEl.src assignment — `.src =` alone can't tell an <img> from a
// <video> apart, so this only catches the tag-attribute form plus the common
// `video`/`audio`/`player`/`sound`-named variable convention for the
// property-assignment form. <audio> belongs here for exactly the same reason <video>
// does: both are governed by media-src, and both fail SILENTLY — the element mounts,
// shows its controls, and simply never plays.
const RAW_VIDEO_SRC_RE = /(?:<(?:video|audio|source)\b[^>]*\bsrc\s*=\s*|\b\w*(?:video|audio|player|sound)\w*\s*\.\s*src\s*=\s*)["'`](https?:\/\/([\w.-]+)[^"'`]*)["'`]/gi

// Leaflet's L.tileLayer(url, opts) takes its FIRST argument as a URL template —
// this is the single most common way a map widget breaks: the model reaches for
// familiar OSM/Mapbox boilerplate instead of ctx.map.tileUrl(), Leaflet mounts and
// pans/zooms fine, but every tile <img> request is silently CSP-blocked (img-src
// has no allowance for third-party tile hosts) and the map renders blank/grey
// forever with nothing in the console pointing at why.
const RAW_TILE_LAYER_RE = /\.\s*tileLayer\s*\(\s*["'`](https?:\/\/[^"'`]+)["'`]/g

// ECharts' registerMap(name, geoJson) also accepts a URL STRING in place of an
// already-fetched GeoJSON object — a convenience that fetches it internally and
// fails the exact same silent way under connect-src 'none' as any other library
// "helpfully" fetching on your behalf (see the CHART LIBRARIES prompt section).
const RAW_REGISTER_MAP_URL_RE = /\bregisterMap\s*\(\s*["'`][^"'`]*["'`]\s*,\s*["'`](https?:\/\/[^"'`]+)["'`]/g

// Mapbox GL JS / MapLibre GL JS render VECTOR tiles, fetching the style JSON and
// every tile themselves via XHR/fetch. That used to be categorically impossible
// (connect-src was 'none'); it is now possible against a SAME-ORIGIN style, since
// connect-src allows the app's own origin. What still cannot work is pointing one at
// a third-party style/tile host — mapbox://, api.maptiler.com, demotiles.maplibre.org
// — which is exactly the boilerplate a model reaches for from memory.
const VECTOR_MAP_FOREIGN_STYLE_RE = /\b(?:mapboxgl|maplibregl)\b[\s\S]{0,400}?\bstyle\s*:\s*["'`](?:mapbox:\/\/|https?:\/\/)[^"'`]*["'`]/

// The workaround a model invents once it knows ctx.image() bypasses img-src but has
// not connected that ctx.map.tileUrl() exists: wrapping a tile TEMPLATE in
// ctx.image(). It cannot work — the {z}/{x}/{y} tokens are substituted by Leaflet
// AFTER ctx.image() has already percent-encoded them into the proxy's `u` param, so
// the proxy is asked to fetch a URL containing the literal text "{z}". Every tile
// 502s and the map stays blank, which looks identical to the CSP block it was
// invented to route around. Observed in a real build.
const TILE_TEMPLATE_THROUGH_IMAGE_RE = /ctx\s*\.\s*image\s*\([^)]*\{\s*[zxy]\s*\}/

// Leaflet ships its layout in a stylesheet the widget must load itself — there is no
// bundler doing it. Without leaflet.css the map container collapses (tiles are
// absolutely positioned by that stylesheet), so L.map() mounts, pans and zooms
// perfectly while rendering a blank box. Cost a full billed repair round in a real
// build, diagnosed as a tile problem because that is what it looks like.
const LEAFLET_USE_RE = /\bL\s*\.\s*map\s*\(|\bleaflet(?:@[\d.]+)?['"`]\s*\)/
const LEAFLET_CSS_RE = /leaflet[\w@./-]*\.css/

/** A fetch whose URL is unambiguously one of OUR OWN proxy URLs and is a REAL,
 *  fetchable URL — `fetch(ctx.image(u))`, `fetch(ctx.map.streetViewUrl(p))`. The
 *  sandbox's connect-src allows the app's own origin, so these WORK and must not be
 *  flagged; they are how a widget reads image BYTES (a canvas composite, a WebGL
 *  texture upload) rather than only displaying them.
 *
 *  `ctx.map.tileUrl()` is DELIBERATELY excluded even though it is same-origin: it
 *  returns a URL TEMPLATE with literal `{z}/{x}/{y}` tokens, so fetching it directly
 *  asks the tile route for zoom level "{z}" and always 400s. It is a real defect, just
 *  no longer a CSP one — keep flagging it. */
const SAME_ORIGIN_FETCH_RE = /\b(?:fetch|XMLHttpRequest)\s*\(\s*ctx\s*\.\s*(?:image|video|map\s*\.\s*streetViewUrl)\b/g

/** Each direct network primitive the code uses, named for a diagnostic.
 *
 *  These CANNOT work against an external host: the sandbox's connect-src allows only the
 *  app's own origin and the module CDNs. The regex above already existed for the
 *  connections popover, but nothing ever treated a hit as a DEFECT — so generated code
 *  that reached for fetch() shipped, rendered blank, and told nobody why. lintWidgetCode
 *  now uses this, which is also what feeds the repair turn. */
export function detectDirectNetworkCalls(code: string): string[] {
  if (!code) return []
  // Blank out the legitimate same-origin calls first, so a widget that reads its own
  // proxied tile bytes is not sent through a repair round for code that works.
  const stripped = stripComments(code).replace(SAME_ORIGIN_FETCH_RE, '')
  const found: string[] = []
  for (const api of ['fetch', 'WebSocket', 'EventSource', 'XMLHttpRequest'] as const) {
    if (new RegExp(`\\b${api}\\s*\\(`).test(stripped)) found.push(`${api}()`)
  }
  // sendBeacon is blocked by the same directive but reads differently in code.
  if (/\bsendBeacon\s*\(/.test(stripped)) found.push('navigator.sendBeacon()')
  return found
}

/** True when the code assigns a literal external image URL straight to a `src` —
 *  this CANNOT work: the sandbox's img-src allowlist is short (module CDNs + the
 *  app's own storage/proxy origins), so the load is silently CSP-blocked and the
 *  image renders broken. Feeds lintWidgetCode, which points the fix at
 *  ctx.image(url) (see app/widgets/sandbox.ts). */
export function detectRawExternalImageSrc(code: string): boolean {
  if (!code) return false
  const stripped = stripComments(code)
  RAW_IMAGE_SRC_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = RAW_IMAGE_SRC_RE.exec(stripped))) {
    const host = m[2]!.toLowerCase()
    if (!ASSET_ALLOWED_HOSTS.has(host)) return true
  }
  return false
}

/** True when the code assigns a literal external video URL straight to a `<video>`/
 *  `<source>` src — this CANNOT work: the sandbox's media-src allowlist is the same
 *  short CDN list as img-src, so the load is silently CSP-blocked and the video
 *  never plays. Feeds lintWidgetCode, which points the fix at ctx.video(url) (see
 *  app/widgets/sandbox.ts). */
export function detectRawExternalVideoSrc(code: string): boolean {
  if (!code) return false
  const stripped = stripComments(code)
  RAW_VIDEO_SRC_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = RAW_VIDEO_SRC_RE.exec(stripped))) {
    const host = m[2]!.toLowerCase()
    if (!ASSET_ALLOWED_HOSTS.has(host)) return true
  }
  return false
}

/** True when the code imports an `html` binding from preact/react rather than from
 *  `htm`. Neither library exports one: `html` is htm's tagged template, usually bound
 *  to preact's `h`. The module then dies on load with "does not provide an export named
 *  'html'" and the widget is a blank tile — a real starter build shipped exactly this.
 *  Feeds lintWidgetCode, which points at `https://esm.sh/htm/preact`. */
export function detectHtmlImportedFromPreact(code: string): boolean {
  if (!code) return false
  const stripped = stripComments(code)
  HTML_FROM_PREACT_RE.lastIndex = 0
  return HTML_FROM_PREACT_RE.test(stripped)
}

const BROWSER_STORAGE = ['localStorage', 'sessionStorage', 'indexedDB'] as const
// `localStorage.getItem(…)`, `window.localStorage[k]`, `indexedDB?.open(…)`: the name, then a member access.
const BROWSER_STORAGE_USE_RE = /(?<![\w$])(localStorage|sessionStorage|indexedDB)\s*(?:\?\.|\.|\[)/g
// `const ls = window.localStorage` / `self['indexedDB']`: read off the global, used later.
const BROWSER_STORAGE_GLOBAL_RE = /\b(?:window|self|globalThis)\s*(?:\??\.\s*(localStorage|sessionStorage|indexedDB)\b|\[\s*(['"`])(localStorage|sessionStorage|indexedDB)\2\s*\])/g

/** The browser storage APIs the code touches, which the widget frame does not have. The
 *  sandbox is `allow-scripts` only, an opaque origin, so localStorage, sessionStorage and
 *  indexedDB throw a SecurityError on first touch. A model reaches for them to keep a high
 *  score or a draft, wraps the call in try/catch "in case storage is blocked", and the widget
 *  boots and passes every check while losing everything it saves: two of three planned game
 *  builds in the 2026-11 speed test did exactly that. Feeds lintWidgetCode, which points at
 *  ctx.store. Names come back in a fixed order, so the finding names what to remove. */
export function detectBrowserStorage(code: string): string[] {
  if (!code) return []
  const stripped = stripComments(code)
  const found = new Set<string>()
  for (const m of stripped.matchAll(BROWSER_STORAGE_USE_RE)) found.add(m[1]!)
  for (const m of stripped.matchAll(BROWSER_STORAGE_GLOBAL_RE)) found.add((m[1] ?? m[3])!)
  return BROWSER_STORAGE.filter((name) => found.has(name))
}

/** True when the code loads a STYLESHEET from a host `style-src` does not allow.
 *
 *  A web font is the case that actually happens: a model reaches for
 *  `<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter…">`
 *  because that is how every page on the web loads a font. The sandbox allows
 *  fonts.gstatic.com (where the font FILES live) but not fonts.googleapis.com (where
 *  the stylesheet describing them lives), so the request is refused, the CSP violation
 *  is reported as a widget ERROR, and the widget silently falls back to the default
 *  font — a real starter build failed its smoke verdict on exactly this while looking
 *  perfect on screen. Feeds lintWidgetCode, which points at the system font stack. */
export function detectBlockedStylesheetHost(code: string): boolean {
  if (!code) return false
  const stripped = stripComments(code)
  // Google Fonts' CSS endpoint carries no `.css` extension, and is far and away the
  // common case, so it is matched by host rather than by shape.
  if (/https?:\/\/fonts\.googleapis\.com\//i.test(stripped)) return true
  // `<link rel="stylesheet" href="https://…">` written into markup, in either
  // attribute order.
  for (const tag of stripped.match(/<link\b[^>]*>/gi) ?? []) {
    if (!/stylesheet/i.test(tag)) continue
    const m = /\bhref\s*=\s*["'`]?(https?:\/\/([\w.-]+))/i.exec(tag)
    if (m && !ASSET_ALLOWED_HOSTS.has(m[2]!.toLowerCase())) return true
  }
  // `el.href = 'https://…/x.css'` — the createElement('link') form. Scoped to a `.css`
  // path so an ordinary outbound <a href> (which is a navigation, not a resource load,
  // and perfectly fine) is never flagged.
  STYLESHEET_HREF_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = STYLESHEET_HREF_RE.exec(stripped))) {
    if (!ASSET_ALLOWED_HOSTS.has(m[2]!.toLowerCase())) return true
  }
  // `@import` inside an injected <style> block — same directive, same silent failure.
  IMPORT_RULE_RE.lastIndex = 0
  while ((m = IMPORT_RULE_RE.exec(stripped))) {
    if (!ASSET_ALLOWED_HOSTS.has(m[1]!.toLowerCase())) return true
  }
  return false
}

/** True when the code hands a raw http(s) URL literal straight to Leaflet's
 *  `L.tileLayer(...)` or ECharts' `registerMap(name, url)` instead of
 *  `ctx.map.tileUrl()` / a pre-fetched GeoJSON object — this CANNOT work: the
 *  sandbox's img-src CSP has no allowance for third-party tile/asset hosts, so
 *  every tile or GeoJSON request is silently blocked and the map renders blank.
 *  Feeds lintWidgetCode, which points the fix at ctx.map.tileUrl() (tiles) or
 *  ctx.data.http() (a GeoJSON asset) — see app/codegen/widgetPrompt.ts MAPS. */
export function detectHardcodedMapAssetUrl(code: string): boolean {
  if (!code) return false
  const stripped = stripComments(code)
  RAW_TILE_LAYER_RE.lastIndex = 0
  if (RAW_TILE_LAYER_RE.test(stripped)) return true
  RAW_REGISTER_MAP_URL_RE.lastIndex = 0
  return RAW_REGISTER_MAP_URL_RE.test(stripped)
}

/** True when the code points a Mapbox GL JS / MapLibre GL JS map at a THIRD-PARTY
 *  style or tile host. The library itself is fine now (connect-src allows the app's
 *  own origin, so a same-origin raster style renders), but a foreign style URL —
 *  `mapbox://styles/...`, api.maptiler.com, demotiles.maplibre.org — is still blocked
 *  and still produces a permanently blank map. Feeds lintWidgetCode. */
export function detectVectorMapLibraryUsage(code: string): boolean {
  if (!code) return false
  return VECTOR_MAP_FOREIGN_STYLE_RE.test(stripComments(code))
}

/** True when the code wraps a tile URL TEMPLATE in ctx.image(). This cannot work:
 *  ctx.image() percent-encodes its argument immediately, so the literal `{z}` tokens
 *  are baked into the proxy URL before Leaflet ever gets to substitute them, and
 *  every tile request 502s. Feeds lintWidgetCode, which points at ctx.map.tileUrl(). */
export function detectTileTemplateThroughImageProxy(code: string): boolean {
  if (!code) return false
  return TILE_TEMPLATE_THROUGH_IMAGE_RE.test(stripComments(code))
}

/** True when the code builds a Leaflet map without ever loading leaflet.css. The map
 *  mounts and behaves correctly but renders as a blank box, because that stylesheet
 *  is what positions the tile layer. Feeds lintWidgetCode. */
export function detectLeafletWithoutStylesheet(code: string): boolean {
  if (!code) return false
  const stripped = stripComments(code)
  if (!LEAFLET_USE_RE.test(stripped)) return false
  return !LEAFLET_CSS_RE.test(stripped)
}

/** True when the code calls ctx.usage.record — the one channel that makes a
 *  viewer's own data visible to OTHER players of the same published widget (see
 *  app/widgets/sandbox.ts). Drives the header disclosure badge: shown only for a
 *  widget that actually uses this, not blanket on every public/installed widget,
 *  since most never touch it. */
export const detectsUsageRecording = memoByCode(detectsUsageRecordingUncached)
function detectsUsageRecordingUncached(code: string): boolean {
  if (!code) return false
  return /\bctx\s*\.\s*usage\s*\.\s*record\s*\(/.test(code)
}

/** True when the code touches ctx.room — the audience-scoped shared live board
 *  of a PUBLIC widget (shared writes, realtime events, presence). Drives the
 *  header "public widget" badge + risk popover (WidgetsPublicBadge), same
 *  only-when-actually-used stance as detectsUsageRecording above. */
export const detectsRoomUsage = memoByCode(detectsRoomUsageUncached)
function detectsRoomUsageUncached(code: string): boolean {
  if (!code) return false
  return /\bctx\s*\.\s*room\s*\.\s*\w/.test(code)
}

/** True when the code touches ctx.wallet — address reads or transaction
 *  proposals. Every call is consent/approval-gated host-side; this detector
 *  only drives the disclosure badge so the risk is visible BEFORE first use. */
export const detectsWalletUsage = memoByCode(detectsWalletUsageUncached)
function detectsWalletUsageUncached(code: string): boolean {
  if (!code) return false
  return /\bctx\s*\.\s*wallet\s*\.\s*\w/.test(code)
}

export const scanWidgetCode = memoByCode(scanWidgetCodeUncached)
function scanWidgetCodeUncached(code: string): ScannedConnections {
  if (!code) return { venueIds: [], openApis: [], custom: null }

  // Explicit provider literals: ctx.data.history({ provider: 'oanda', … }).
  const venueIds: string[] = []
  const seenVenue = new Set<string>()
  const provRe = /provider\s*:\s*['"`]([\w-]+)['"`]/g
  let m: RegExpExecArray | null
  while ((m = provRe.exec(code))) {
    const id = m[1]!
    if (!seenVenue.has(id)) {
      seenVenue.add(id)
      venueIds.push(id)
    }
  }

  // Custom fetch: a network primitive present anywhere in the code. Collect the
  // distinct non-CDN hosts referenced so the popover can name them.
  const hasFetch = NETWORK_PRIMITIVE.test(code)
  const hosts: string[] = []
  if (hasFetch) {
    const seenHost = new Set<string>()
    const urlRe = /https?:\/\/([\w.-]+)/g
    let u: RegExpExecArray | null
    while ((u = urlRe.exec(code))) {
      const host = u[1]!.toLowerCase()
      if (MODULE_CDN_HOSTS.has(host) || seenHost.has(host)) continue
      seenHost.add(host)
      hosts.push(host)
    }
  }

  // Public endpoints read through the keyless proxy. Comment-stripped, for the reason
  // the whole of stripComments() exists: the system prompt tells the model what NOT to
  // fetch, and a model that echoes that back as a "don't call https://… directly"
  // comment would otherwise have the host it was warned off listed as a data source.
  const openApis: ScannedOpenApi[] = []
  const stripped = stripComments(code)
  if (OPEN_HTTP_CALL.test(stripped)) {
    const seenApi = new Set<string>()
    URL_LITERAL.lastIndex = 0
    let a: RegExpExecArray | null
    while ((a = URL_LITERAL.exec(stripped)) && openApis.length < MAX_OPEN_APIS) {
      const host = a[1]!.toLowerCase()
      // A library import and an allowed asset host are code and pictures, not data.
      if (MODULE_CDN_HOSTS.has(host) || ASSET_ALLOWED_HOSTS.has(host)) continue
      if (seenApi.has(host)) continue
      seenApi.add(host)
      openApis.push({ host, url: a[0]! })
    }
  }

  return { venueIds, openApis, custom: hasFetch ? { hosts } : null }
}
