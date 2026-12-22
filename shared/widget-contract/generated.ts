// GENERATED from shared/widget-contract/widget-contract.schema.json by
// scripts/gen-widget-contract.mjs. Do not edit: change the schema, then run
// `bun run gen:contract`. The desktop app's Rust types come from the same schema.

/**
 * Every message in either direction carries this envelope. `__nexow` is stripped before a message is matched against the unions below.
 */
export interface Envelope {
  __nexow: true
  type: string
}

/** Widget frame -> host (a 'widget' or 'repl' frame). */
export type InboundMessage =
  | ContextMenu
  | SiteOpen
  | Focus
  | KeyDown
  | Log
  | ErrorReport
  | Ready
  | BootDone
  | BusEmit
  | StateSet
  | PersistenceRequest
  | EmbedRequest
  | DataRequest
  | StoreRequest
  | FilesRequest
  | GlanceRequest
  | UsageRequest
  | ScoresRequest
  | ApiRequest
  | RoomRequest
  | RoomSubscribe
  | RoomUnsubscribe
  | WalletRequest
  | BackendCall
  | AppRequest
  | DbQuery
  | RealtimeSubscribe
  | RealtimeUnsubscribe
  | RealtimePublish
  | RealtimePresence
  | RealtimeUnpresence
  | DataSubscribe
  | DataUnsubscribe
  | CaptureResult
  | EvalResult
  | PerfResult
  | ActionsResult

/** Host -> widget frame (a 'widget' or 'repl' frame). */
export type OutboundMessage =
  | Init
  | EvalRequest
  | CaptureRequest
  | ActionsRequest
  | ActionsCancel
  | PerfRequest
  | ThemeUpdate
  | DataPause
  | DataResume
  | FrameHold
  | FrameRelease
  | FilesChanged
  | FilesDropped
  | FilesResponse
  | DataResponse
  | EmbedResponse
  | StoreResponse
  | PersistenceResponse
  | GlanceResponse
  | UsageResponse
  | ScoresResponse
  | ApiResponse
  | RoomResponse
  | WalletResponse
  | BackendResponse
  | AppResponse
  | DbResponse
  | RealtimeResponse
  | RealtimeEvent
  | RealtimeRoster
  | DataTick
  | BusDeliver
  | RoomDeliver

/** Wire ('link' mode) frame -> host. Handled by LinksRuntime.vue, not useWidgetBridge. */
export type LinkInboundMessage = Ready | Log | ErrorReport | LinkOut

/** Host -> Wire ('link' mode) frame. */
export type LinkOutboundMessage = Init | LinkIn

export interface WidgetTheme {
  dark: boolean
  colors: {
    background: string
    text: string
    grid: string
    up: string
    down: string
    accent: string
  }
}

export interface WidgetUser {
  id: string
  username: string | null
  name: string | null
  avatarUrl: string | null
}

export type FrameMode = 'widget' | 'repl' | 'link'

export type EmbedMethod = 'camera' | 'clear' | 'file' | 'media' | 'pc' | 'phone' | 'web'

export type DataMethod =
  | 'account'
  | 'calendar'
  | 'calendarBusy'
  | 'chatMessages'
  | 'chats'
  | 'closePosition'
  | 'collection'
  | 'collections'
  | 'count'
  | 'customApi'
  | 'delete'
  | 'economy'
  | 'feed'
  | 'history'
  | 'http'
  | 'mail'
  | 'mailThread'
  | 'mapGeocode'
  | 'mapStreetViewAt'
  | 'mcpCall'
  | 'mcpTools'
  | 'optionsChain'
  | 'order'
  | 'positions'
  | 'query'
  | 'retrieve'
  | 'scrape'
  | 'scroll'
  | 'search'
  | 'sheet'
  | 'sheetTabs'
  | 'upsert'
  | 'venueGet'
  | 'venueSend'

export type StoreMethod = 'delete' | 'get' | 'list' | 'put'

export type PersistenceMethod = 'flush' | 'status'

export type FilesMethod = 'add' | 'content' | 'download' | 'dropTarget' | 'list' | 'open' | 'read' | 'remove' | 'save' | 'url'

export type GlanceMethod = 'clear' | 'set'

export type UsageMethod = 'list' | 'record'

export type ScoresMethod = 'board' | 'submit'

export type ApiMethod = 'get' | 'info' | 'post' | 'self' | 'selfPost'

export type RoomMethod = 'delete' | 'get' | 'info' | 'list' | 'members' | 'put' | 'send'

export type WalletMethod = 'address' | 'proposeTransfer'

export type AppMethod = 'join' | 'me' | 'members' | 'target'

export interface ContextMenu {
  type: 'contextmenu'
  x: number
  y: number
}

/**
 * A link was clicked inside the widget: the RAW href, the link's frame-local rect, and the modifier-click escape hatch.
 */
export interface SiteOpen {
  type: 'site:open'
  href: string
  text?: string
  x: number
  y: number
  w: number
  h: number
  alt?: boolean
}

export interface Focus {
  type: 'focus'
}

export interface KeyDown {
  type: 'keydown'
  key: string
  code?: string
  altKey?: boolean
  shiftKey?: boolean
  metaKey?: boolean
  ctrlKey?: boolean
}

export interface Log {
  type: 'log'
  level?: string
  message?: string
}

export interface ErrorReport {
  type: 'error'
  message?: string
}

/** The sandbox document loaded and is waiting for 'init'. */
export interface Ready {
  type: 'ready'
}

/** The widget module's render() settled (successfully or into showError()). Once per document. */
export interface BootDone {
  type: 'boot:done'
}

export interface BusEmit {
  type: 'bus:emit'
  topic: string
  payload?: unknown
  /** The delivery this emit happened inside; '' when the widget emitted on its own. */
  trace?: string
}

export interface StateSet {
  type: 'state:set'
  state?: Record<string, unknown>
}

export interface PersistenceRequest {
  type: 'persistence:request'
  reqId: number
  method: PersistenceMethod
}

export interface EmbedRequest {
  type: 'embed:request'
  reqId: number
  method: EmbedMethod
  params?: Record<string, unknown>
}

export interface DataRequest {
  type: 'data:request'
  reqId: number
  method: DataMethod
  params?: Record<string, unknown>
}

export interface StoreRequest {
  type: 'store:request'
  reqId: number
  method: StoreMethod
  key?: string
  value?: unknown
}

export interface FilesRequest {
  type: 'files:request'
  reqId: number
  method: FilesMethod
  /** May carry File/Blob values. */
  params?: unknown
}

export interface GlanceRequest {
  type: 'glance:request'
  reqId: number
  method: GlanceMethod
  payload?: unknown
}

export interface UsageRequest {
  type: 'usage:request'
  reqId: number
  method: UsageMethod
  params?: Record<string, unknown>
}

export interface ScoresRequest {
  type: 'scores:request'
  reqId: number
  method: ScoresMethod
  params?: Record<string, unknown>
}

export interface ApiRequest {
  type: 'api:request'
  reqId: number
  method: ApiMethod
  params?: Record<string, unknown>
}

export interface RoomRequest {
  type: 'room:request'
  reqId: number
  method: RoomMethod
  params?: Record<string, unknown>
}

export interface RoomSubscribe {
  type: 'room:subscribe'
}

/** Accepted by the web host; the current sandbox runtime never sends it. */
export interface RoomUnsubscribe {
  type: 'room:unsubscribe'
}

export interface WalletRequest {
  type: 'wallet:request'
  reqId: number
  method: WalletMethod
  params?: Record<string, unknown>
}

/**
 * Invoke one named route of the widget's own deployed backend. Answered by 'backend:response' ({ok} envelope).
 */
export interface BackendCall {
  type: 'backend:call'
  reqId: number
  name: string
  input?: unknown
}

export interface AppRequest {
  type: 'app:request'
  reqId: number
  method: AppMethod
  params?: Record<string, unknown>
}

export interface DbQuery {
  type: 'db:query'
  reqId: number
  collection: string
  q?: Record<string, unknown>
}

export interface RealtimeSubscribe {
  type: 'realtime:subscribe'
  channel: string
}

export interface RealtimeUnsubscribe {
  type: 'realtime:unsubscribe'
  channel: string
}

export interface RealtimePublish {
  type: 'realtime:publish'
  reqId: number
  channel: string
  event: string
  payload?: unknown
}

export interface RealtimePresence {
  type: 'realtime:presence'
  channel: string
}

export interface RealtimeUnpresence {
  type: 'realtime:unpresence'
  channel: string
}

export interface DataSubscribe {
  type: 'data:subscribe'
  subId: number
  params: Record<string, unknown>
}

export interface DataUnsubscribe {
  type: 'data:unsubscribe'
  subId: number
}

/** Reply to 'capture:request': the widget's #root as a PNG data URL, or an error. */
export interface CaptureResult {
  type: 'capture:result'
  reqId: number
  dataUrl?: string
  width?: number
  height?: number
  error?: string
}

/**
 * Reply to 'eval:request' from a 'repl' frame. `value` is always a pre-rendered string; ok:false means it threw.
 */
export interface EvalResult {
  type: 'eval:result'
  reqId: number
  ok?: boolean
  kind?: string
  value?: string
}

export interface ActionsResult {
  type: 'actions:result'
  reqId: number
  result?: unknown
  error?: string
}

export interface ActionsRequest {
  type: 'actions:request'
  reqId: number
  action?: string
  input?: unknown
}

export interface ActionsCancel {
  type: 'actions:cancel'
  reqId: number
}

/** Reply to 'perf:request': a snapshot-and-reset delta of the sandbox's own runtime metrics. */
export interface PerfResult {
  type: 'perf:result'
  reqId: number
  sample?: Record<string, unknown>
}

/** A Wire forwards a message out of one of its ends. */
export interface LinkOut {
  type: 'link:out'
  to?: 'A' | 'B'
  topic: string
  payload?: unknown
  trace?: string
}

/**
 * Boot the frame. Widget code arrives LINKED (a data: entry URL plus, for a multi-file widget, an import map), never as source; a link failure arrives as linkError instead. Link-mode frames get only mode/theme/entryUrl|linkError.
 */
export interface Init {
  type: 'init'
  mode: FrameMode
  entryUrl?: string
  imports?: Record<string, string>
  linkError?: string
  theme: WidgetTheme | null
  state?: Record<string, unknown>
  user?: WidgetUser | null
  /**
   * Absolute origin for same-origin proxy URLs (ctx.image/ctx.video/ctx.map tiles); '' when there is none.
   */
  appOrigin?: string
}

export interface EvalRequest {
  type: 'eval:request'
  reqId: number
  source: string
}

export interface CaptureRequest {
  type: 'capture:request'
  reqId: number
  opts?: Record<string, unknown>
}

export interface PerfRequest {
  type: 'perf:request'
  reqId: number
}

export interface ThemeUpdate {
  type: 'theme:update'
  theme: WidgetTheme
}

export interface DataPause {
  type: 'data:pause'
}

export interface DataResume {
  type: 'data:resume'
}

export interface FrameHold {
  type: 'frame:hold'
}

export interface FrameRelease {
  type: 'frame:release'
}

export interface FilesChanged {
  type: 'files:changed'
  files: unknown[]
}

export interface FilesDropped {
  type: 'files:dropped'
  files: unknown[]
}

export interface FilesResponse {
  type: 'files:response'
  reqId: number
  /** May carry an ArrayBuffer (transferred). */
  result?: unknown
  error?: string
}

export interface DataResponse {
  type: 'data:response'
  reqId: number
  result?: unknown
  error?: string
}

export interface EmbedResponse {
  type: 'embed:response'
  reqId: number
  result?: unknown
  error?: string
}

export interface StoreResponse {
  type: 'store:response'
  reqId: number
  result?: unknown
  error?: string
}

export interface PersistenceResponse {
  type: 'persistence:response'
  reqId: number
  result?: unknown
  error?: string
}

export interface GlanceResponse {
  type: 'glance:response'
  reqId: number
  result?: unknown
  error?: string
}

export interface UsageResponse {
  type: 'usage:response'
  reqId: number
  result?: unknown
  error?: string
}

export interface ScoresResponse {
  type: 'scores:response'
  reqId: number
  result?: unknown
  error?: string
}

export interface ApiResponse {
  type: 'api:response'
  reqId: number
  result?: unknown
  error?: string
}

export interface RoomResponse {
  type: 'room:response'
  reqId: number
  result?: unknown
  error?: string
}

export interface WalletResponse {
  type: 'wallet:response'
  reqId: number
  result?: unknown
  error?: string
}

/** {ok} envelope: ONLY ok:false rejects, so a null/false/[] result resolves as a value. */
export interface BackendResponse {
  type: 'backend:response'
  reqId: number
  ok: boolean
  result?: unknown
  error?: string
}

export interface AppResponse {
  type: 'app:response'
  reqId: number
  ok: boolean
  result?: unknown
  error?: string
}

export interface DbResponse {
  type: 'db:response'
  reqId: number
  ok: boolean
  result?: unknown
  error?: string
}

export interface RealtimeResponse {
  type: 'realtime:response'
  reqId: number
  ok: boolean
  result?: unknown
  error?: string
}

export interface RealtimeEvent {
  type: 'realtime:event'
  channel: string
  event: string
  payload?: unknown
  from?: unknown
  at?: number
}

export interface RealtimeRoster {
  type: 'realtime:roster'
  channel: string
  members: unknown[]
}

/** One live-subscription update, or its terminal error. */
export interface DataTick {
  type: 'data:tick'
  subId: number
  candle?: unknown
  error?: string
}

export interface BusDeliver {
  type: 'bus:deliver'
  topic: string
  payload?: unknown
  trace?: string
}

export interface RoomDeliver {
  type: 'room:deliver'
  kind: 'change' | 'event' | 'members'
  event?: string
  payload?: unknown
  from?: unknown
  item?: unknown
  members?: unknown[]
}

export interface LinkIn {
  type: 'link:in'
  from?: 'A' | 'B'
  topic: string
  payload?: unknown
  trace?: string
}
