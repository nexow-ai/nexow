// The pure half of useWidgetBridge (the host side of the widget iframe postMessage
// bridge): its types, the options a host passes, the shared context its parts are
// built from, and the helpers that read nothing but their arguments. No Vue, no
// composables — the stateful parts live in the sibling bridge*.ts factories.
import type { WidgetTheme } from '~/widgets/theme'
import type { BridgeMessage, BridgeMessageType } from '~/widgets/bridgeMessages'
import type { WidgetDataItem, WidgetLogEntry } from '~/widgets/db'
import type { EmbeddedMedia, WebEmbedBlock } from '~/widgets/embedMedia'
import type { WidgetDemoData } from '~/widgets/demoData'
import type { WidgetFile } from '~/widgets/files'
import { ASSETS_DIR, assetPointerPath, type WidgetAsset } from '~/widgets/assets'
import type { ForwardedShortcutKey } from '~/composables/shortcuts/useAppShortcuts'

// Account / trading / query / vector: when no provider is named, pick the first
// connected venue that exposes the requested capability (a broker for
// account/trading, a SQL database for query, a vector database for vectorSearch —
// the marker the whole vector surface is gated on).
export type BrokerCapability =
  | 'fetchAccount'
  | 'fetchPositions'
  | 'placeOrder'
  | 'closePosition'
  | 'query'
  | 'fetchSheet'
  | 'calendarEvents'
  | 'mailThreads'
  | 'fetchChats'
  | 'vectorSearch'
  | 'fetchFeed'
  | 'fetchOptionsChain'
  | 'fetchEconomic'
  | 'restGet'
  | 'restSend'
  | 'mcpCall'
  | 'restCustomApi'
  | 'scrape'

export type EmbedRequestMessage = Extract<BridgeMessage, { type: 'embed:request' }>
export type FilesRequestMessage = Extract<BridgeMessage, { type: 'files:request' }>

export type WebEmbedCheckResponse = {
  finalUrl?: string
  embeddable?: boolean
  block?: WebEmbedBlock
}

export async function postJson<T>(url: string, body: Record<string, unknown>): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return await res.json() as T
}

/** A link click inside a widget, mapped out of the iframe into viewport space. */
export interface SiteOpenRequest {
  /** The RAW href attribute — unresolved, so "/alice" is still distinguishable. */
  href: string
  /** The link's own text, echoed on the flyer so it reads as *this* link. */
  text: string
  /** A modifier or middle click: open a real browser tab, not a widget. */
  alt: boolean
  /** The link's on-screen rect, in viewport coords. */
  rect: { x: number; y: number; w: number; h: number }
}

/** One Terminal command's outcome. `value` is ALWAYS a string: the sandbox
 *  renders the result itself (see replRuntime.ts), because a live value would be
 *  either unclonable across the frame boundary or far too large to copy. */
export interface WidgetEvalResult {
  ok: boolean
  value: string
  kind: 'undefined' | 'null' | 'boolean' | 'number' | 'bigint' | 'string' | 'symbol' | 'function' | 'object' | 'error'
}

export const EVAL_KINDS = new Set<WidgetEvalResult['kind']>([
  'undefined', 'null', 'boolean', 'number', 'bigint', 'string', 'symbol', 'function', 'object', 'error'
])

/**
 * The message types that mean "this widget draws from something the host fetches"
 * (the ask) and "the host has given it some" (the answer). Kept together so the two
 * halves of the first-content signal can never drift apart.
 *
 * ctx.store / ctx.state are deliberately absent: they resolve from the device in a
 * microtask and are already restored before the first render, so waiting on them
 * would mean waiting for something that has already happened.
 */
export const CONTENT_REQUESTS = new Set(['data:request', 'data:subscribe', 'api:request'])
export const CONTENT_REPLIES = new Set(['data:response', 'data:tick', 'api:response'])

/** What a host hands useWidgetBridge: accessor callbacks over the iframe it owns. */
export interface WidgetBridgeOptions {
  /** Watching someone else's screen in a room (0212): market reads only — see spectatorGate. */
  spectator?: () => boolean
  iframe: () => HTMLIFrameElement | null
  widgetId: () => string
  /** The widget's SOURCE TREE. A legacy single-string widget arrives here as one
   *  index.js via versionFiles(), so there is no second shape to handle. */
  files: () => WidgetFile[]
  theme: () => WidgetTheme
  onContextMenu: (p: { x: number; y: number }) => void
  /** A link was clicked inside the widget; `rect` is already in VIEWPORT coords.
   *  Optional on purpose: this bridge also runs on public post/profile routes, in
   *  community and marketplace previews, in ThumbnailStage and in collab guest
   *  sessions — hosts with no writable canvas to open a widget onto. Leave it off
   *  and the message is dropped, which is exactly today's behaviour. */
  onOpenSite?: (p: SiteOpenRequest) => void
  onFocus: () => void
  onShortcutKey: (e: ForwardedShortcutKey) => void
  onLog: (e: WidgetLogEntry) => void
  /** ctx.db.query / ctx.backend.call found no deployment and answered empty. Optional:
   *  only a host that can offer the viewer a Deploy has a use for it. */
  onBackendMissing?: () => void
  onEmbed: (media: EmbeddedMedia | null) => void
  /** ctx.files may ADD, change or remove the widget's files here (the owner's own
   *  dashboard). Absent/false: reads only. */
  filesWritable?: () => boolean
  /** ctx.files.open(path) — the host shows its full-screen file viewer. */
  onOpenFile?: (path: string, edit: boolean) => void
  /** The widget started (true) or stopped (false) accepting dropped files (ctx.files.onDrop). */
  onFilesDropTarget?: (on: boolean) => void
  /** The document's render() settled (or threw into its error panel) — the host's
   *  loading indicator can come down. Optional: a host that shows nothing while a
   *  widget boots simply never asks. */
  onBooted?: () => void
  /** The widget received its first CONTENT — a data/api reply or a live tick.
   *  'boot:done' only means render() returned, which for the data-driven widgets
   *  this app is made of is the empty chart, not the chart. A host that stands a
   *  still image in for a booting widget needs the later moment; everything else
   *  simply never asks. Fires at most once per document. */
  onContent?: () => void
  /** Lineage override for hosts whose widgetId is synthetic (a marketplace or
   *  community preview mount): lets ctx.room resolve the published widget's
   *  live room without a local widget record. */
  lineageId?: () => string | null
  /** The ctx.scores game key when the host already knows it (the mobile embed
   *  page reads it off the head server-side). Otherwise it is resolved from
   *  lineageId / the widget record — see ~/widgets/scores. */
  scoresGameKey?: () => string | null
  /** Display title for the consent/approval modals ctx.room/ctx.wallet raise. */
  title?: () => string
  /** Feed-preview mode: embed requests resolve without the web-embed plan gate
   *  or the embeddability preflight — the host renders a static card, nothing
   *  external ever loads, so neither check has anything to protect. */
  inertEmbeds?: () => boolean
  /** The published demo snapshot (market candles only — see ~/widgets/demoData)
   *  replayed when a history request fails, so preview surfaces render alive for
   *  readers without the author's connectors. */
  demoData?: () => WidgetDemoData | null
  /** Mobile private embeds boot without the full dashboard hydration. These provide
   *  the widget-local durable state/store the sandbox expects. */
  initialState?: () => Record<string, unknown> | null
  initialStoreItems?: () => WidgetDataItem[] | null
  mobilePersistenceSeed?: () => import('~/widgets/mobilePersistence/client').MobilePersistenceSeed | null
  mobileSharedSnapshot?: () => import('~/widgets/dataCollab/contracts').DataSessionInfo | null
  mobileModuleImports?: () => Record<string, string> | null
  onPersistenceChange?: (snapshot: import('~/widgets/mobilePersistence/journal').PersistenceSnapshot) => void
  /** Access token for mobile-only state/store endpoints. It is intentionally not a
   *  refresh token; the WebView can reload to get a fresh access token from Flutter. */
  mobileAuthToken?: () => string | null
  mobileDataSession?: () => import('~/widgets/dataCollab/mobile').MobileDataSession | null
  /** True only when lineageId is the viewer's OWN widget, read from their own docs. Elsewhere
   *  (a community preview) the injected lineage is just a claim on a stranger's post, which
   *  nothing verifies, so it must not reach writes made with the viewer's credentials. */
  lineageOwned?: () => boolean
  /** Held open while a widget runs from its on-device copy, because that copy's state may
   *  be older than the server's. Writes wait here: they go out if it resolves, and are
   *  dropped if it rejects (the host found newer data and is remounting). */
  mobileWriteGate?: () => Promise<void> | null
  /** 'repl' = a Terminal frame (the Logs tab): the same ctx, built by a sandbox
   *  that never imports the widget module. Every data/store/room/wallet request it
   *  makes is answered exactly as a widget's would be — reusing this bridge is the
   *  whole point, since a narrower host would be a second path to the same
   *  money-moving calls with different checks. What it must NOT do is stand in for
   *  the widget on the shared registries (the Links hub, the connection chips, the
   *  published-data call log): it is a console, not a second instance. */
  mode?: () => 'widget' | 'repl'
  /** Report this frame's data calls to the widget's Stats tab (server activity). Off for
   *  hosts whose widget id is synthetic (thumbnails, community / marketplace previews,
   *  shared tiles): the same rule as the Runtime's `stats="off"`. Absent = report. */
  reportActivity?: () => boolean
}

/** The inbound message one handler receives: exactly the union member
 *  parseBridgeMessage() validated for that type. */
export type BridgeMessageOf<K extends BridgeMessageType> = Extract<BridgeMessage, { type: K }>

/** One handler per inbound type, keyed by the known BridgeMessageType union — a new
 *  message type is a compile-time gap in the merged map. Each part of the bridge
 *  supplies a Pick of this. */
export type BridgeHandlers = { [K in BridgeMessageType]: (m: BridgeMessageOf<K>) => void }

/** Post one message into the frame — the bridge's single outbound choke point. */
export type BridgePost = (msg: Record<string, unknown>, transfer?: Transferable[]) => void

/** What every part of ONE bridge shares. useWidgetBridge creates it once per running
 *  iframe — never a module-level singleton: each mounted widget has its own. */
export interface BridgeContext {
  opts: WidgetBridgeOptions
  post: BridgePost
  isRepl: () => boolean
  /** Latches that describe the bridge, not any one channel (see useWidgetBridge). */
  shared: {
    roomPaused: boolean
    roomDisposed: boolean
  }
}

export function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

export function roomItemOf(row: { key: string; value: unknown; author_id: string | null; updated_at: string }) {
  const at = new Date(row.updated_at).getTime()
  return {
    key: row.key,
    value: row.value ?? null,
    authorId: row.author_id ?? null,
    updatedAt: Number.isFinite(at) ? at : Date.now()
  }
}

export function fileEntry(a: WidgetAsset) {
  return { path: a.displayPath, name: a.pointer.name, kind: a.pointer.kind, mime: a.pointer.mime, size: a.pointer.size }
}

/** The pointer path for a widget-chosen name: `report.csv` and `assets/report.csv` both
 *  land at `assets/report.csv.json`. */
export function savePointerPath(raw: string): string {
  const clean = raw.trim().replace(/^\.?\//, '')
  return assetPointerPath(clean.startsWith(`${ASSETS_DIR}/`) ? clean : `${ASSETS_DIR}/${clean}`)
}

export function resolveEmbedParams(params: unknown): { url: string; title?: string } {
  const p = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>
  return {
    url: String(p.url ?? ''),
    title: typeof p.title === 'string' ? p.title : undefined
  }
}

export function resolveCameraParams(params: unknown): { title?: string; facingMode?: 'user' | 'environment' } {
  const p = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>
  const facingMode = p.facingMode === 'environment' ? 'environment' : p.facingMode === 'user' ? 'user' : undefined
  return {
    title: typeof p.title === 'string' ? p.title : undefined,
    facingMode
  }
}

export function resolvePcParams(params: unknown): { vmId: string; title?: string } {
  const p = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>
  return {
    vmId: typeof p.vmId === 'string' ? p.vmId : '',
    title: typeof p.title === 'string' ? p.title : undefined
  }
}

/** What resolveCapable throws when no connected venue offers `capability`. */
export function connectCapabilityMessage(capability: BrokerCapability): string {
  return capability === 'query' ? 'Connect a database (e.g. ClickHouse) to run queries'
    : capability === 'fetchSheet' ? 'Connect a spreadsheet (e.g. Google Sheets) for this operation'
    : capability === 'calendarEvents' ? 'Connect a calendar (e.g. Google Calendar) for this operation'
    : capability === 'fetchChats' ? 'Connect WhatsApp for this operation'
    : capability === 'mailThreads' ? 'Connect a mailbox (e.g. Gmail) for this operation'
    : capability === 'vectorSearch' ? 'Connect a vector database (e.g. Qdrant) for this operation'
    : capability === 'fetchFeed' ? 'Connect a social account (e.g. Telegram) for this operation'
    : capability === 'fetchOptionsChain' ? 'Connect an options-capable data venue (e.g. Massive) for this operation'
    : capability === 'fetchEconomic' ? 'Connect an economic-data venue (e.g. Massive) for this operation'
    : capability === 'restGet' ? 'Connect a venue with a REST read surface (e.g. Massive) for this operation'
    : capability === 'restSend' || capability === 'mcpCall' ? 'Connect a venue that accepts changes or MCP calls (e.g. GitHub) for this operation'
    : capability === 'restCustomApi' ? 'Connect a custom API for this operation'
    : capability === 'scrape' ? 'Connect a scraping service (e.g. Firecrawl) for this operation'
    : 'Connect a broker (e.g. OANDA) for this operation'
}
