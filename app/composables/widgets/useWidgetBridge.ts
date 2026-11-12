// Bridges postMessage between the host and a sandboxed widget iframe. Keeps
// WidgetRuntime thin: it owns the iframe element, theme, and code, and hands us
// accessor callbacks. We resolve data/trading requests to the right provider +
// the user's connection (the host holds the keys; the iframe only sees results)
// and stream subscriptions back in. Behaviour is identical to the old inline
// implementation in WidgetRuntime.vue — only the dispatch was tidied into a map.
import type {
  Candle,
  ClosePositionParams,
  CustomApiParams,
  DataParams,
  DbCountParams,
  DbDeleteParams,
  DbRetrieveParams,
  DbScrollParams,
  DbSearchParams,
  DbUpsertParams,
  HttpParams,
  OrderParams,
  QueryParams,
  EconomicParams,
  OptionsChainParams,
  ScrapeParams,
  SheetParams,
  SheetTabsParams,
  SocialFeedParams,
  VenueRestParams
} from '~/connections/contract'
import type { WidgetTheme } from '~/widgets/theme'
import { parseBridgeMessage, type BridgeMessage, type BridgeMessageType } from '~/widgets/bridgeMessages'
import { deleteWidgetDataItem, getWidgetDataItem, getWidgetRecord, getWidgetState, listWidgetData, putWidgetDataItem, setWidgetState, type WidgetDataItem, type WidgetLogEntry } from '~/widgets/db'
import { useSupabaseClient } from '#imports'
import { PROVIDERS, defaultProviderFor, type ProviderConnection } from '~/connections'
import { mobileDiag } from '~/connections/mobileDiagnostics'
import { assertCredentialsAvailable, ConnectRequiredError } from '~/connections/credentials'
import { canonicalVenueId } from '~/connections/connectionTypes'
import { hubHistory, hubSubscribe } from '~/connections/dataHub'
import { storeValueCopy } from '~/widgets/storeValue'
import { createGlancePublisher } from '~/widgets/glancePublisher'
import { normalizeGlance } from '~/native/glanceContract'
import {
  emptyBoard,
  gameKeyFor,
  isGameKey,
  mobileScoresTransport,
  normalizeLimit,
  normalizePeriod,
  normalizeScore,
  parseBoard,
  parseSubmit,
  type ScoreBoard,
  type ScoreSubmitResult
} from '~/widgets/scores'
import { useConnections } from '~/composables/connections/useConnections'
import { useWidgetConnections } from '~/composables/widgets/useWidgetConnections'
import { useWidgetDataCalls } from '~/composables/widgets/useWidgetDataCalls'
import { useWidgetDataFeed } from '~/composables/widgets/useWidgetDataFeed'
import { useWidgetBus } from '~/composables/links/useWidgetBus'
import { useOrderConfirm } from '~/composables/widgets/useOrderConfirm'
import { useAuth } from '~/composables/account/useAuth'
import { useWidgetRooms, type WidgetRoomConsumer, type WidgetRoomHandle } from '~/composables/widgets/useWidgetRooms'
import { useWidgetRoomGrants } from '~/composables/widgets/useWidgetRoomGrants'
import { useWidgetAppChannels, type WidgetAppChannelHandle } from '~/composables/widgets/useWidgetAppChannels'
import { useWidgetDeployAttempts } from '~/composables/widgets/useWidgetDeployAttempts'
import { useSolanaWallet } from '~/composables/marketplace/useSolanaWallet'
import type { WidgetAppTargetInfo, WidgetRoomInfo, WidgetRoomMember, WidgetUser, WalletTransferResult } from '~/widgets/sandbox'
import {
  appMeFromResponse,
  appMembersFromResponse,
  backendNotDeployedLog,
  backendReply,
  checkAppPublish,
  EMPTY_DB_PAGE,
  isValidChannelName,
  membersMayPublish,
  pageFromRows,
  planDbQuery,
  resolveAppTarget as resolveAppTargetFrom,
  UNREACHABLE_REPLY,
  type AppTargetResolution,
  type BridgeReply,
  type WidgetAppMemberRow
} from '~/widgets/apps/bridgeReplies'
import { appManifestOf, isAppWidget } from '~/widgets/apps/tree'
import type { Json } from '~/types/database.types'
import { resolveCameraEmbed, resolveFileEmbed, resolveMediaEmbed, resolvePcEmbed, resolvePhoneEmbed, resolveWebEmbed, type EmbeddedMedia, type WebEmbedBlock } from '~/widgets/embedMedia'
import { demoHistoryFor, recordDemoHistory, type WidgetDemoData } from '~/widgets/demoData'
import type { WidgetFile } from '~/widgets/files'
import {
  ASSETS_DIR,
  assetDisplayPath,
  assetFiles,
  assetKindOf,
  assetPathFor,
  assetPointerPath,
  demoTreeKey,
  fileExtension,
  findAsset,
  isAssetPointerPath,
  type AssetPointer,
  type WidgetAsset
} from '~/widgets/assets'
import { AssetStoreError, assetBytes, assetUrl, isFrameLoadableUrl, putAsset } from '~/widgets/assetStore'
import { commitAssetChange } from '~/widgets/assetCommit'
import { linkWidgetFiles } from '~/widgets/moduleGraph'
import { roughByteSize } from '~/widgets/stats/size'
import { recordConnectorCall, recordConnectorTick, venueIdFromDataParams } from '~/monitor/connectorStats'
import type { WidgetPerfProbe } from '~/widgets/stats/types'
import type { ForwardedShortcutKey } from '~/composables/shortcuts/useAppShortcuts'

// Account / trading / query / vector: when no provider is named, pick the first
// connected venue that exposes the requested capability (a broker for
// account/trading, a SQL database for query, a vector database for vectorSearch —
// the marker the whole vector surface is gated on).
type BrokerCapability =
  | 'fetchAccount'
  | 'fetchPositions'
  | 'placeOrder'
  | 'closePosition'
  | 'query'
  | 'fetchSheet'
  | 'vectorSearch'
  | 'fetchFeed'
  | 'fetchOptionsChain'
  | 'fetchEconomic'
  | 'restGet'
  | 'restCustomApi'
  | 'scrape'

type EmbedRequestMessage = Extract<BridgeMessage, { type: 'embed:request' }>
type FilesRequestMessage = Extract<BridgeMessage, { type: 'files:request' }>

type WebEmbedCheckResponse = {
  finalUrl?: string
  embeddable?: boolean
  block?: WebEmbedBlock
}

async function postJson<T>(url: string, body: Record<string, unknown>): Promise<T> {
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

const EVAL_KINDS = new Set<WidgetEvalResult['kind']>([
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
const CONTENT_REQUESTS = new Set(['data:request', 'data:subscribe', 'api:request'])
const CONTENT_REPLIES = new Set(['data:response', 'data:tick', 'api:response'])

export function useWidgetBridge(opts: {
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
  /** Access token for mobile-only state/store endpoints. It is intentionally not a
   *  refresh token; the WebView can reload to get a fresh access token from Flutter. */
  mobileAuthToken?: () => string | null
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
}): {
  onMessage(e: MessageEvent): void
  clearSubs(): void
  pauseData(): void
  resumeData(): void
  postTheme(): void
  capture(req: { pixelRatio: number; backgroundColor?: string }): Promise<{ dataUrl: string; width: number; height: number }>
  evaluate(source: string): Promise<WidgetEvalResult>
  perfProbe(): Promise<WidgetPerfProbe>
  /** Has this document asked the host for content it hasn't been given yet? */
  awaitingContent(): boolean
  /** Tell the frame its files changed (ctx.files.onChange). */
  postFilesChanged(): void
  /** Files were dropped on this widget: add them to its files, then tell the frame. */
  dropFiles(list: File[]): Promise<void>
  dispose(): void
} {
  const isRepl = () => opts.mode?.() === 'repl'
  const { connections, ensureLoaded, runtimeConnFor, isVenueConnected } = useConnections()

  /**
   * Every data request resolves against connections.value — which a freshly opened
   * tab populates ASYNCHRONOUSLY (store read + vault decrypt). Runtime.vue fires
   * ensureLoaded() on mount but doesn't await it, so a widget's first ctx.data call
   * could race the load and see NO connections: keyed venues then failed with
   * "Connect <venue> to use this data" on every fresh tab until a reload, while the
   * long-lived tab worked. Awaiting the (single-flight, memoized) load first closes
   * the race; once loaded it resolves synchronously.
   */
  function connectionsReady(): Promise<void> {
    return Promise.resolve(ensureLoaded())
  }
  const widgetConn = useWidgetConnections()
  const bus = useWidgetBus()
  // This frame's registration with the Wire routing hub, released by identity (a
  // widget can be mounted in more than one place at once). Null for a Terminal frame,
  // which never registers.
  let unregisterBus: (() => void) | null = null
  const orderConfirm = useOrderConfirm()
  // Web embeds are a paid rung (see ~/billing/webEmbedTiers). Safe to resolve here
  // whether or not there is a current component instance — the gate must never be
  // the reason a widget runtime fails to construct.
  const webAccess = useWebEmbedAccess()
  // The one-free-website allowance a link click may have minted for THIS widget.
  const siteQuota = useSiteLaunchQuota()
  const auth = useAuth()
  const supabase = useSupabaseClient()
  const mobileStore = new Map<string, WidgetDataItem>()
  let mobileStoreSeeded = false

  function cloneJson<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T
  }

  function mobileToken(): string | null {
    return opts.mobileAuthToken?.() || null
  }

  function mobileHeaders(): Record<string, string> {
    const token = mobileToken()
    return token ? { authorization: `Bearer ${token}` } : {}
  }

  function seedMobileStore(): void {
    if (mobileStoreSeeded) return
    mobileStoreSeeded = true
    for (const item of opts.initialStoreItems?.() ?? []) {
      if (!item || typeof item.key !== 'string') continue
      mobileStore.set(item.key, cloneJson(item))
    }
  }

  async function mobileStoreRequest(method: 'list' | 'get' | 'put' | 'delete', key?: string, value?: unknown): Promise<unknown> {
    if (method === 'put' || method === 'delete') await opts.mobileWriteGate?.()
    const token = mobileToken()
    if (!token) throw new Error('Mobile widget session expired')
    const res = await $fetch<{ result: unknown }>(`/api/mobile/widgets/${encodeURIComponent(opts.widgetId())}/store`, {
      method: 'POST',
      headers: mobileHeaders(),
      body: { method, key, value }
    })
    return res.result
  }

  async function persistMobileState(state: Record<string, unknown>): Promise<void> {
    await opts.mobileWriteGate?.()
    const token = mobileToken()
    if (!token) throw new Error('Mobile widget session expired')
    await $fetch<unknown>(`/api/mobile/widgets/${encodeURIComponent(opts.widgetId())}/state`, {
      method: 'PUT',
      headers: mobileHeaders(),
      body: { state }
    })
  }

  async function readInitialWidgetState(): Promise<Record<string, unknown>> {
    const seeded = opts.initialState?.()
    if (seeded && typeof seeded === 'object') return cloneJson(seeded)
    return await getWidgetState(opts.widgetId())
  }

  // The person currently viewing this widget, for ctx.user — null when signed out
  // (the same sandboxed runtime also mounts on public, signed-out-reachable
  // surfaces like a community widget preview). Read fresh at 'ready' time rather
  // than cached, so a frame swap after sign-in/out picks up the change.
  function currentWidgetUser(): WidgetUser | null {
    if (!auth.isAuthenticated.value) return null
    const uid = auth.userId.value
    if (!uid) return null
    const profile = auth.profile.value
    return {
      id: uid,
      username: profile?.username ?? null,
      name: profile?.display_name ?? null,
      avatarUrl: profile?.avatar_url ?? null
    }
  }

  // ── ctx.room / ctx.wallet ──────────────────────────────────────────────────
  // The live-room registry, the viewer's one-time consents, and the wallet
  // state are all captured HERE (setup context); the handlers below run from
  // postMessage events where composables can no longer be called.
  const rooms = useWidgetRooms()
  const roomGrants = useWidgetRoomGrants()
  const solWallet = useSolanaWallet()

  function widgetTitle(): string {
    const t = opts.title?.()
    return t && t.trim() ? t.trim() : 'This widget'
  }

  // One realtime handle per bridge (per running iframe); the registry dedupes
  // to one channel per lineage underneath. `roomWanted` remembers that the
  // CURRENT document asked for deliveries, so pause/resume can drop and
  // re-acquire the channel without the widget noticing.
  let roomHandle: WidgetRoomHandle | null = null
  let roomWanted = false
  let roomPaused = false
  // Set for good by dispose(). Every room/wallet path awaits something (a
  // lineage read, an RPC, a consent modal) and can resume after the widget is
  // gone; without this flag such a continuation would acquire a channel nobody
  // will ever release — a live socket and a stale presence entry until reload.
  let roomDisposed = false
  let roomConsentInflight: Promise<boolean> | null = null
  let walletAddressConsentInflight: Promise<boolean> | null = null
  // One approval at a time per widget. Untrusted code can call proposeTransfer
  // in a loop; each call would otherwise append another non-dismissible modal
  // to the shared queue and wall off the host UI faster than it can be cleared.
  let walletTransferInflight = false

  /** The published identity ctx.room is keyed on. Preview hosts inject it via
   *  opts.lineageId; canvas widgets resolve it from their record — the sandbox
   *  itself never sees it (widget_usage precedent). */
  async function resolveRoomLineage(): Promise<string | null> {
    const injected = opts.lineageId?.()
    if (injected) return injected
    try {
      const record = await getWidgetRecord(opts.widgetId())
      return record?.lineage?.id ?? null
    } catch {
      return null
    }
  }

  /** The lineage to act on with the viewer's own credentials. See lineageOwned for why this is
   *  stricter than resolveRoomLineage, whose writes each ask for consent first. */
  async function resolveOwnLineage(): Promise<string | null> {
    const injected = opts.lineageOwned?.() ? opts.lineageId?.() : null
    if (injected) return injected
    return (await getWidgetRecord(opts.widgetId()))?.lineage?.id ?? null
  }

  /** The board ctx.scores reads and writes: the host's key, else the lineage,
   *  else (a record that predates lineage) the widget's own id. A preview mount
   *  with a synthetic widgetId and no lineage has no board. */
  async function resolveScoresGame(): Promise<string | null> {
    const pinned = opts.scoresGameKey?.()
    if (isGameKey(pinned)) return pinned
    const injected = opts.lineageId?.()
    if (isGameKey(injected)) return injected
    try {
      const record = await getWidgetRecord(opts.widgetId())
      return record ? gameKeyFor(record.lineage?.id, opts.widgetId()) : null
    } catch {
      return null
    }
  }

  // ── ctx.backend / ctx.app / ctx.db / ctx.realtime ─────────────────────────
  // The APP side of a widget that ships app.json + backend/. Same ownership
  // model as ctx.room: the registry and the consent gate are captured here in
  // setup context; the handlers below run from postMessage events.
  const appChannels = useWidgetAppChannels()
  const deployAttempts = useWidgetDeployAttempts()

  // Which deployment this copy talks to, resolved ONCE per document and cached
  // as a promise so a burst of first calls shares one lookup. Dropped on
  // 'ready' (a fresh document after a redeploy must see the new target) and
  // when nothing is deployed yet — briefly, so a widget polling an app its
  // author is deploying right now picks the deployment up without a reload,
  // while one that will never be deployed is not asking the server per call.
  let appTargetPromise: Promise<AppTargetResolution> | null = null
  let appTargetMissAt = 0
  const APP_TARGET_MISS_TTL_MS = 30_000
  // Per document: a widget polling an undeployed backend logs this once, not per poll.
  let backendMissLogged = false

  /** The reply stays the documented empty value (the widget renders its empty state);
   *  this is what tells the host and the builder why it was empty. */
  function noteBackendMissing(surface: 'ctx.db.query' | 'ctx.backend.call', name: string): void {
    opts.onBackendMissing?.()
    // A build's deploy is on its way: the widget booted first, and will re-render when it lands.
    // Logged as an error, this would read as a fault in the code the builder just wrote.
    if (deployAttempts.attempts.value[opts.widgetId()]?.state === 'deploying') return
    if (backendMissLogged) return
    backendMissLogged = true
    opts.onLog({ level: 'error', message: backendNotDeployedLog(surface, name, isAppWidget(opts.files())), time: Date.now() })
  }
  let appJoinConsentInflight: Promise<boolean> | null = null

  function resolveAppTarget(): Promise<AppTargetResolution> {
    if (appTargetPromise && (appTargetMissAt === 0 || Date.now() - appTargetMissAt < APP_TARGET_MISS_TTL_MS)) {
      return appTargetPromise
    }
    appTargetMissAt = 0
    const p = (async (): Promise<AppTargetResolution> => {
      let record: Awaited<ReturnType<typeof getWidgetRecord>> | null = null
      try {
        record = await getWidgetRecord(opts.widgetId())
      } catch {
        record = null
      }
      const lineageId = opts.lineageId?.() ?? record?.lineage?.id ?? null
      const resolved = await resolveAppTargetFrom(record?.app ?? null, lineageId, async (lid) => {
        return await postJson<{ deploymentId: string | null; live: boolean }>('/api/widgets/apps/resolve', { lineageId: lid })
      })
      if (!resolved.deploymentId) appTargetMissAt = Date.now()
      return resolved
    })()
    appTargetPromise = p
    return p
  }

  // The viewer's ACTIVE membership of the target, cached per document like the
  // target: ctx.realtime.publish and .presence ask on every call and the answer
  // rarely changes. A "not a member" answer is re-asked after the same miss TTL
  // (they may join in another tab); a successful ctx.app.join() drops it at once.
  // RLS on realtime.messages is the real gate — this only keeps a non-member's
  // send from reporting true.
  let appMemberPromise: Promise<WidgetAppMemberRow | null> | null = null
  let appMemberMissAt = 0

  function resolveAppMember(t: AppTargetResolution): Promise<WidgetAppMemberRow | null> {
    if (appMemberPromise && (appMemberMissAt === 0 || Date.now() - appMemberMissAt < APP_TARGET_MISS_TTL_MS)) {
      return appMemberPromise
    }
    appMemberMissAt = 0
    const p: Promise<WidgetAppMemberRow | null> = appPost('/api/widgets/apps/me', { lineageId: t.lineageId, target: t.target })
      .then((raw) => {
        const me = appMeFromResponse(raw)
        return me && me.status === 'active' ? me : null
      })
      .catch(() => null)
      .then((me) => {
        if (!me && appMemberPromise === p) appMemberMissAt = Date.now()
        return me
      })
    appMemberPromise = p
    return p
  }

  /** POST one of the /api/widgets/apps/* routes with the viewer's session. A
   *  body that carries the `{ ok, … }` contract is handed back whatever the
   *  status (the route may say ok:false with a 4xx); anything else that is not
   *  2xx throws, which the callers map to "backend unreachable". */
  async function appPost(path: string, body: Record<string, unknown>): Promise<unknown> {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    })
    const text = await res.text()
    let parsed: unknown = null
    try {
      parsed = text ? JSON.parse(text) : null
    } catch {
      parsed = null
    }
    if (parsed && typeof parsed === 'object' && 'ok' in (parsed as Record<string, unknown>)) return parsed
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return parsed
  }

  /** The channels the manifest of the tree this document runs declares, when it
   *  is an app. Used only to short-circuit a subscribe to an undeclared channel
   *  and a publish/presence on one not open to members — RLS is the real gate;
   *  this keeps a typo from opening a socket that will never deliver. */
  function manifestChannels(): Record<string, { publish?: string }> | null {
    try {
      const parsed = appManifestOf(opts.files())
      if (!parsed?.ok) return null
      return parsed.manifest.channels ?? {}
    } catch {
      return null
    }
  }

  function declaredChannels(): Set<string> | null {
    const channels = manifestChannels()
    return channels ? new Set(Object.keys(channels)) : null
  }

  /** The "join this app" consent gating ctx.app.join(). Single-flight so a
   *  burst of join() calls raises one modal. An existing member skips it: the
   *  server already knows them, and re-asking would be the annoying kind of
   *  safe. */
  function ensureAppJoinConsent(t: AppTargetResolution): Promise<boolean> {
    if (appJoinConsentInflight) return appJoinConsentInflight
    appJoinConsentInflight = (async () => {
      try {
        const me = appMeFromResponse(await appPost('/api/widgets/apps/me', { lineageId: t.lineageId, target: t.target }))
        if (me && me.status === 'active') return true
        if (roomDisposed) return false
        let appName: string | null = null
        try {
          const parsed = appManifestOf(opts.files())
          appName = parsed?.ok ? parsed.manifest.name : null
        } catch {
          appName = null
        }
        let ownerName: string | null = null
        if (t.target === 'canonical') {
          try {
            const record = await getWidgetRecord(opts.widgetId())
            ownerName = record?.lineage?.originAuthorUsername ?? null
          } catch {
            ownerName = null
          }
        }
        return await orderConfirm.requestOrderConfirm({
          kind: 'appJoin',
          widgetTitle: widgetTitle(),
          appName,
          ownerName
        })
      } finally {
        appJoinConsentInflight = null
      }
    })()
    return appJoinConsentInflight
  }

  // Channels the CURRENT document asked for (by name) and the handles actually
  // held. Mirrors roomWanted/roomHandle: pauseData releases every handle but
  // keeps the wanted sets, resumeData re-acquires them, dispose drops both. The
  // roomPaused/roomDisposed latches are shared — they describe the bridge, not
  // the room. A channel is held while ANY of three reasons wants it: the frame
  // subscribed (appWanted), asked for its roster (appPresenceWanted), or sent on
  // it (appPublishWanted — kept until the document goes, so the next send does
  // not pay a join). appPresenceLive marks the channels where this viewer is
  // actually presented; roster pushes reach the frame only for those.
  const appWanted = new Set<string>()
  const appPresenceWanted = new Set<string>()
  const appPublishWanted = new Set<string>()
  const appPresenceLive = new Set<string>()
  const appHandles = new Map<string, WidgetAppChannelHandle>()

  function appChannelWanted(channel: string): boolean {
    return appWanted.has(channel) || appPresenceWanted.has(channel) || appPublishWanted.has(channel)
  }

  function acquireAppChannel(channel: string): Promise<WidgetAppChannelHandle | null> {
    if (roomDisposed || roomPaused || !appChannelWanted(channel)) return Promise.resolve(null)
    const held = appHandles.get(channel)
    if (held) return Promise.resolve(held)
    return resolveAppTarget().then((t) => {
      if (!t.deploymentId) return null
      if (roomDisposed || roomPaused || !appChannelWanted(channel)) return null
      const existing = appHandles.get(channel)
      if (existing) return existing
      const handle = appChannels.acquire(t.deploymentId, channel, {
        onEvent: (event, payload, from, at) => {
          if (appWanted.has(channel)) post({ type: 'realtime:event', channel, event, payload, from, at })
        },
        onMembers: (members) => {
          if (appPresenceLive.has(channel)) post({ type: 'realtime:roster', channel, members })
        }
      })
      appHandles.set(channel, handle)
      return handle
    })
  }

  function releaseAppChannel(channel: string): void {
    appPresenceLive.delete(channel)
    appHandles.get(channel)?.release()
    appHandles.delete(channel)
  }

  function releaseAllAppChannels(): void {
    appPresenceLive.clear()
    for (const handle of appHandles.values()) handle.release()
    appHandles.clear()
  }

  /** Present this viewer on `channel` and start pushing its roster — only on a
   *  channel the manifest opens to members (the insert policy presence needs)
   *  and only for an active member. Anything else answers the frame `[]` once
   *  and tracks nothing; the channel stays WANTED, so a later ctx.app.join() or
   *  a resume re-evaluates it. */
  async function startPresence(channel: string): Promise<void> {
    const none = () => post({ type: 'realtime:roster', channel, members: [] })
    if (!auth.isAuthenticated.value || !membersMayPublish(manifestChannels(), channel)) return none()
    const t = await resolveAppTarget()
    if (!t.deploymentId || !t.lineageId) return none()
    const me = await resolveAppMember(t)
    if (!me) return none()
    if (roomDisposed || roomPaused || !appPresenceWanted.has(channel)) return
    const handle = await acquireAppChannel(channel)
    if (!handle || !appPresenceWanted.has(channel) || appPresenceLive.has(channel)) return
    appPresenceLive.add(channel)
    handle.track({ id: me.id, username: me.username, name: me.name, avatarUrl: me.avatarUrl })
    post({ type: 'realtime:roster', channel, members: handle.members() })
  }

  type RoomInfoFull = WidgetRoomInfo & { ownerName: string | null }

  async function fetchRoomInfo(lineageId: string): Promise<RoomInfoFull> {
    const none: RoomInfoFull = { enabled: false, audience: null, canJoin: false, ownerName: null }
    const { data, error } = await supabase.rpc('widget_room_info', { p_lineage: lineageId })
    if (error || !data || typeof data !== 'object') return none
    const info = data as Record<string, unknown>
    const audience = info.audience
    return {
      enabled: info.enabled === true,
      audience: audience === 'everyone' || audience === 'followers' || audience === 'friends' || audience === 'friend_tag'
        ? audience
        : null,
      canJoin: info.canJoin === true,
      ownerName: typeof info.ownerName === 'string' ? info.ownerName : null
    }
  }

  const roomConsumer: WidgetRoomConsumer = {
    onChange: (item) => post({ type: 'room:deliver', kind: 'change', item }),
    onEvent: (event, payload, from) => post({ type: 'room:deliver', kind: 'event', event, payload, from }),
    onMembers: (members) => post({ type: 'room:deliver', kind: 'members', members })
  }

  /** Acquire (or reuse) this widget's room channel. Returns null once the
   *  widget is disposed or its screen is paused — an off-screen participant
   *  must not sit in the roster, and a disposed one has nobody left to release
   *  the handle. Callers treat null as the ctx.room no-op result. */
  function joinRoomChannel(lineageId: string): WidgetRoomHandle | null {
    if (roomDisposed || roomPaused) return null
    if (roomHandle) return roomHandle
    roomHandle = rooms.acquire(lineageId, roomConsumer)
    // Present the viewer in the roster only after they consented to the live
    // session (and only when signed in — anonymous presence is theatre).
    const user = currentWidgetUser()
    if (user && roomGrants.has(opts.widgetId(), 'room')) roomHandle.track(user)
    return roomHandle
  }

  function leaveRoomChannel(): void {
    roomHandle?.release()
    roomHandle = null
  }

  /**
   * The one-time "join live session" consent gating every ACTIVE room op
   * (put/delete/send + presence). Passive reads never come through here — RLS
   * already scopes them server-side. Single-flight so a burst of first writes
   * raises one modal, not a queue of identical ones.
   */
  function ensureRoomConsent(lineageId: string): Promise<boolean> {
    const widgetId = opts.widgetId()
    if (roomGrants.has(widgetId, 'room')) return Promise.resolve(true)
    if (roomConsentInflight) return roomConsentInflight
    roomConsentInflight = (async () => {
      try {
        const info = await fetchRoomInfo(lineageId)
        if (roomDisposed) return false
        if (!info.enabled || !info.canJoin) return false
        const proceed = await orderConfirm.requestOrderConfirm({
          kind: 'roomJoin',
          widgetTitle: widgetTitle(),
          audience: info.audience,
          ownerName: info.ownerName
        })
        if (!proceed) return false
        // Record the consent even if the widget is gone by now — the person
        // said yes to THIS widget, and re-asking on the next mount would be
        // the annoying kind of safe. Joining, however, is skipped: a channel
        // acquired here would have no owner left to release it.
        roomGrants.grant(widgetId, 'room')
        if (roomDisposed) return false
        // Join now so presence appears and the first send() has a channel; the
        // widget's own room:subscribe may not have fired yet.
        const handle = joinRoomChannel(lineageId)
        const user = currentWidgetUser()
        if (handle && user) handle.track(user)
        return true
      } finally {
        roomConsentInflight = null
      }
    })()
    return roomConsentInflight
  }

  /** The one-time "share my wallet address" consent, single-flighted for the
   *  same reason as the room join: a widget can fire address() in a loop, and
   *  each ungated call would stack another identical modal. */
  function ensureWalletAddressConsent(widgetId: string): Promise<boolean> {
    if (roomGrants.has(widgetId, 'walletAddress')) return Promise.resolve(true)
    if (walletAddressConsentInflight) return walletAddressConsentInflight
    walletAddressConsentInflight = (async () => {
      try {
        const proceed = await orderConfirm.requestOrderConfirm({
          kind: 'walletAddress',
          widgetTitle: widgetTitle()
        })
        if (!proceed) return false
        roomGrants.grant(widgetId, 'walletAddress')
        return true
      } finally {
        walletAddressConsentInflight = null
      }
    })()
    return walletAddressConsentInflight
  }

  function roomItemOf(row: { key: string; value: unknown; author_id: string | null; updated_at: string }) {
    const at = new Date(row.updated_at).getTime()
    return {
      key: row.key,
      value: row.value ?? null,
      authorId: row.author_id ?? null,
      updatedAt: Number.isFinite(at) ? at : Date.now()
    }
  }

  /** Execute one ctx.wallet.proposeTransfer — approval modal on EVERY call, no
   *  remembered choice, decline is an expected outcome (never a rejection). */
  async function proposeWalletTransfer(params: Record<string, unknown>): Promise<WalletTransferResult> {
    if (!import.meta.client) return { status: 'unavailable', error: 'No wallet in this context' }
    const [{ isSolanaAddress }, solana] = await Promise.all([
      import('~/marketplace/usdc'),
      import('~/marketplace/solana')
    ])
    const to = typeof params.to === 'string' ? params.to.trim() : ''
    if (!isSolanaAddress(to)) return { status: 'failed', error: 'Invalid recipient address' }
    const amountUsdc = Math.round(Number(params.amountUsdc) * 1e6) / 1e6
    if (!Number.isFinite(amountUsdc) || amountUsdc <= 0) return { status: 'failed', error: 'Invalid amount' }
    // A backend-minted payment intent (ctx.wallet.createIntent on the server) rides along
    // as the memo, so `ctx.wallet.verify` can match the transfer on chain: the verifier
    // requires the memo to carry `nexow:<orderId>` and the intent id IS that order id.
    // Anything that is not a uuid is ignored — the widget cannot aim the memo at a
    // marketplace order, which is the one namespace collision that would matter.
    const paymentId = typeof params.paymentId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(params.paymentId)
      ? params.paymentId.toLowerCase()
      : null
    const reason = typeof params.reason === 'string' && params.reason.trim()
      ? params.reason.trim().slice(0, 200)
      : undefined
    // v1 signs through an injected provider only: the mobile deep-link trip
    // destroys this page (and with it the widget awaiting the answer), so a
    // browser without one gets an honest 'unavailable' instead of a dead end.
    if (!solana.hasPhantom()) {
      return { status: 'unavailable', error: 'No signing wallet in this browser. Use a browser with the Phantom extension, or open this page in Phantom.' }
    }
    // One pending approval per widget: a loop of proposeTransfer calls must not
    // be able to stack non-dismissible modals over the whole app.
    if (walletTransferInflight) {
      return { status: 'failed', error: 'A transfer approval is already pending' }
    }
    let proceed = false
    walletTransferInflight = true
    try {
      proceed = await orderConfirm.requestOrderConfirm({
        kind: 'walletTransfer',
        widgetTitle: widgetTitle(),
        to,
        amountUsdc,
        reason
      })
    } finally {
      walletTransferInflight = false
    }
    if (!proceed) return { status: 'declined' }
    try {
      const chain = await solWallet.loadChain()
      // The memo stamps this transfer as widget-proposed ("nexow:widget:<id>")
      // — never the marketplace's order namespace, so it can't collide with a
      // purchase settlement — unless the widget passed a backend payment intent,
      // whose uuid becomes the memo the server-side verifier matches.
      const signature = await solana.payWithPhantom({
        sellerWallet: to,
        amount: amountUsdc,
        orderId: paymentId ?? `widget:${opts.widgetId()}`,
        mint: chain.usdcMint
      })
      return { status: 'approved', signature }
    } catch (err) {
      if (err instanceof solana.PayError) {
        if (err.code === 'rejected') return { status: 'declined' }
        if (err.code === 'noWallet') return { status: 'unavailable', error: 'No signing wallet in this browser' }
        return { status: 'failed', error: err.code }
      }
      return { status: 'failed', error: String((err as Error)?.message ?? err) }
    }
  }

  // A request may target a specific account on a venue via connectionId/account;
  // otherwise it resolves to that venue's default connection.
  type AccountSelector = { provider?: string; connectionId?: string; account?: string }

  // --- recording what this widget reads (profile data APIs) ------------------
  //
  // The venue a call resolves to is only known inside resolve()/resolveCapable()
  // (it may be auto-selected from the symbol shape), while whether the call
  // SUCCEEDED is only known when its response is posted. So the venue is stashed
  // against the request id here and promoted in post(), which every branch of
  // 'data:request' already funnels through — no per-branch bookkeeping.
  //
  // `reqId` absent means a subscription: it has no single response to wait for, so
  // a resolved subscribe is recorded straight away.
  type DataCallTrack = { reqId?: number; method: string; params?: unknown }

  const dataCalls = useWidgetDataCalls()
  const pendingDataCalls = new Map<number, { method: string; params: unknown; venueId: string }>()
  /** Subscriptions whose first tick the mobile journal has already been told about. */
  const diagTicked = new Set<number>()

  // FIRST CONTENT (see the `onContent` option). Two booleans per document: the widget
  // asked the host for something to draw, and the host has answered at least once.
  let contentAsked = false
  let contentDelivered = false

  function noteDataCall(track: DataCallTrack | undefined, venueId: string): void {
    if (!track) return
    // This log describes what the WIDGET reads — it feeds published profile data
    // APIs and demo snapshots. A call the user typed into the Terminal to poke at
    // something is not part of that contract.
    if (isRepl()) return
    if (typeof track.reqId !== 'number') {
      dataCalls.record(opts.widgetId(), track.method, venueId, track.params)
      return
    }
    // Bounded: a widget that resolves without ever answering (paused, torn down)
    // must not grow this map for the tab's lifetime.
    if (pendingDataCalls.size > 256) pendingDataCalls.clear()
    pendingDataCalls.set(track.reqId, { method: track.method, params: track.params, venueId })
  }

  const dataFeed = useWidgetDataFeed()

  /**
   * The one error path for ctx.data.
   *
   * Before surfacing "Connect <venue> to use this data", ask whether the widget's
   * AUTHOR published this exact read as a profile data API. If they did, the viewer
   * reads the author's cached data instead of being asked to open a brokerage
   * account — which is the entire point of the feature. Anything else, and any
   * failure to serve, surfaces the original error untouched.
   */
  function handleDataError(m: { reqId: number; method: string; params?: unknown }, err: unknown): void {
    const fail = () => post({
      type: 'data:response',
      reqId: m.reqId,
      error: String((err as Error)?.message ?? err)
    })
    if (!(err instanceof ConnectRequiredError)) { fail(); return }
    dataFeed
      .tryFeed(opts.widgetId(), m.method, err.venueId, m.params)
      .then((hit) => {
        if (!hit) { fail(); return }
        // Name the source in the widget's own log: a viewer looking at someone
        // else's numbers should be able to find that out.
        opts.onLog?.({
          level: 'log',
          message: `Reading ${err.venueId} data published by @${hit.author ?? 'the author'}`,
          time: Date.now()
        })
        post({ type: 'data:response', reqId: m.reqId, result: hit.result })
      })
      .catch(fail)
  }

  function settleDataCall(reqId: number, ok: boolean): void {
    const entry = pendingDataCalls.get(reqId)
    if (!entry) return
    pendingDataCalls.delete(reqId)
    if (ok) dataCalls.record(opts.widgetId(), entry.method, entry.venueId, entry.params)
  }

  // Resolve a data request to its provider + the user's connection (if any). The
  // host holds the keys; the iframe only ever sees the resulting candles.
  function resolve(
    params: DataParams,
    track?: DataCallTrack
  ): { provider: (typeof PROVIDERS)[string]; conn: ProviderConnection | null } {
    // Pass the connectedness probe so an omitted `provider` resolves to a venue the user
    // actually has. Without it the old shape heuristic sent AAPL / SPY / EURUSD to Binance
    // whatever they had connected, and the failure surfaced as "invalid symbol" — blaming the
    // symbol for what was really a venue-selection bug.
    // canonicalVenueId: installed widget code may still name a venue by a
    // pre-rename id (e.g. 'polygon_io' → 'massive'); the stored connection is
    // normalized to the new id, so the request must be too.
    const id = canonicalVenueId(params.provider || defaultProviderFor(params.symbol, isVenueConnected))
    const provider = PROVIDERS[id]
    if (!provider) throw new Error(`Unknown data provider: ${id}`)
    // Stamp the resolved venue onto the in-flight net probe BEFORE the
    // connection throws, so a Connect-required failure still attributes in
    // Monitor instead of landing as `unknown`.
    if (track && typeof track.reqId === 'number') {
      const net = netPending.get(track.reqId)
      if (net) {
        net.venueId = id
        net.method = track.method
      }
    }
    const conn = runtimeConnFor(id, { connectionId: params.connectionId, account: params.account })
    // Record the venue the widget ASKED FOR — before any connection check.
    //
    // This used to run only after the two throws below, so a venue the widget genuinely needs
    // but is NOT connected to was never recorded. That is exactly the case the connections
    // popover exists to surface: it already renders a "Not connected → Connect" row per venue,
    // but it never learned about the venue, so an installed widget that needs OANDA showed an
    // empty popover and simply failed at runtime with nothing to act on. Recording the request
    // rather than the success is what makes that UI work.
    widgetConn.record(opts.widgetId(), {
      venueId: id,
      connectionId: params.connectionId,
      account: params.account
    })
    if (provider.requiresKey && !conn) throw new ConnectRequiredError(id, provider.name)
    // The connection exists but this device couldn't read its secrets: refuse here
    // rather than let empty credentials reach the venue and come back as a generic
    // "Missing <Venue> API key" 400 that reads like the venue rejected us.
    assertCredentialsAvailable(provider.name, conn)
    noteDataCall(track, id)
    return { provider, conn }
  }

  function resolveCapable(
    params: AccountSelector | undefined,
    capability: BrokerCapability,
    track?: DataCallTrack
  ): { provider: (typeof PROVIDERS)[string]; conn: ProviderConnection | null } {
    if (params?.provider) {
      const { provider, conn } = resolve({
        symbol: '',
        provider: params.provider,
        connectionId: params.connectionId,
        account: params.account
      }, track)
      if (!provider[capability]) throw new Error(`${provider.name} does not support this operation`)
      return { provider, conn }
    }
    // No venue named: pick the first venue that has a connection AND the capability,
    // resolving to that venue's default account.
    const venueIds = new Set(Object.values(connections.value).map((c) => c.venueId))
    for (const id of venueIds) {
      const provider = PROVIDERS[id]
      if (provider?.[capability]) {
        widgetConn.record(opts.widgetId(), { venueId: id })
        const conn = runtimeConnFor(id)
        assertCredentialsAvailable(provider.name, conn)
        noteDataCall(track, id)
        return { provider, conn }
      }
    }
    throw new Error(
      capability === 'query' ? 'Connect a database (e.g. ClickHouse) to run queries'
      : capability === 'fetchSheet' ? 'Connect a spreadsheet (e.g. Google Sheets) for this operation'
      : capability === 'vectorSearch' ? 'Connect a vector database (e.g. Qdrant) for this operation'
      : capability === 'fetchFeed' ? 'Connect a social account (e.g. Telegram) for this operation'
      : capability === 'fetchOptionsChain' ? 'Connect an options-capable data venue (e.g. Massive) for this operation'
      : capability === 'fetchEconomic' ? 'Connect an economic-data venue (e.g. Massive) for this operation'
      : capability === 'restGet' ? 'Connect a venue with a REST read surface (e.g. Massive) for this operation'
      : capability === 'restCustomApi' ? 'Connect a custom API for this operation'
      : capability === 'scrape' ? 'Connect a scraping service (e.g. Firecrawl) for this operation'
      : 'Connect a broker (e.g. OANDA) for this operation'
    )
  }

  // Host-side subscriptions for the live iframe, keyed by the iframe's subId. Each
  // keeps enough to RE-subscribe (provider + params + conn + the tick/error posters)
  // so an off-screen widget can be paused (upstream dropped, iframe kept) and
  // resumed without the widget's code knowing. `unsub` is null while paused.
  type HostSub = {
    provider: (typeof PROVIDERS)[string]
    params: DataParams
    conn: ProviderConnection | null
    onCandle: (c: Candle) => void
    onError: (message: string) => void
    unsub: (() => void) | null
  }
  const hostSubs = new Map<number, HostSub>()
  // When true (widget's screen is off), no upstream is opened — subscriptions are
  // registered but dormant until resumeData() reopens them.
  let dataPaused = false

  function openSub(entry: HostSub): void {
    if (entry.unsub || dataPaused) return
    entry.unsub = hubSubscribe(entry.provider, entry.params, entry.conn, entry.onCandle, entry.onError)
  }

  // Pause every live subscription: drop its upstream (the hub closes the shared
  // WS/poll once its last subscriber leaves) but keep the entry so it can resume.
  // The live room leaves too — an off-screen participant should not linger in
  // the presence roster; roomWanted remembers to rejoin on resume.
  function pauseData(): void {
    if (dataPaused) return
    dataPaused = true
    roomPaused = true
    // Tell the sandbox to park requestAnimationFrame too: an off-screen game
    // loop drawing into an invisible canvas still runs on the HOST's main
    // thread. 'data:resume' below un-parks it.
    post({ type: 'data:pause' })
    leaveRoomChannel()
    // App channels leave too; appWanted remembers which to re-acquire.
    releaseAllAppChannels()
    for (const entry of hostSubs.values()) {
      try {
        entry.unsub?.()
      } catch {
        // ignore
      }
      entry.unsub = null
    }
  }

  // Resume: reopen every subscription (the hub replays the last candle immediately,
  // and a poll fires at once, so the latest bar catches up), then signal the widget
  // via ctx.onResume so it can refetch history to fill any gap opened while paused.
  function resumeData(): void {
    if (!dataPaused) return
    dataPaused = false
    roomPaused = false
    // Rejoin the live room the widget had subscribed to before the pause. The
    // widget re-reads the board in ctx.onResume (fired below); changes that
    // landed while away also arrive via the registry's resync.
    if (roomWanted && !roomDisposed) {
      void resolveRoomLineage().then(async (lineageId) => {
        if (!lineageId || !roomWanted || roomPaused || roomDisposed || roomHandle) return
        const info = await fetchRoomInfo(lineageId)
        if (!info.enabled || !info.canJoin) return
        if (!roomWanted || roomPaused || roomDisposed) return
        joinRoomChannel(lineageId)
      })
    }
    // Same for the app channels the document held before the pause (and its
    // presence, re-evaluated). Nothing is replayed — the widget re-reads with
    // ctx.db.query in onResume.
    for (const channel of new Set([...appWanted, ...appPublishWanted])) void acquireAppChannel(channel)
    for (const channel of appPresenceWanted) void startPresence(channel)
    for (const entry of hostSubs.values()) openSub(entry)
    post({ type: 'data:resume' })
  }

  // In-flight "Download image" captures, keyed by a host-side reqId the iframe
  // echoes back on 'capture:result'. Each carries a timeout so a wedged capture
  // (CDN import stall, tainted canvas) rejects instead of hanging the caller.
  type CaptureResult = { dataUrl: string; width: number; height: number }
  const pendingCaptures = new Map<
    number,
    { resolve: (r: CaptureResult) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
  >()
  let captureSeq = 0
  const CAPTURE_TIMEOUT_MS = 20000

  function settleCapture(reqId: number, fn: (p: NonNullable<ReturnType<typeof pendingCaptures.get>>) => void) {
    const p = pendingCaptures.get(reqId)
    if (!p) return
    clearTimeout(p.timer)
    pendingCaptures.delete(reqId)
    fn(p)
  }

  // Ask the live iframe to rasterize its own #root to a PNG (the opaque-origin
  // sandbox is the only context that can read that DOM). opts.pixelRatio bakes in
  // devicePixelRatio × the widget's zoom; opts.backgroundColor fills behind
  // transparent content. Resolves with a data URL + the source pixel size.
  function capture(req: { pixelRatio: number; backgroundColor?: string }): Promise<CaptureResult> {
    return new Promise<CaptureResult>((resolve, reject) => {
      if (!opts.iframe()?.contentWindow) {
        reject(new Error('Widget is not running'))
        return
      }
      const reqId = ++captureSeq
      const timer = setTimeout(() => {
        settleCapture(reqId, (p) => p.reject(new Error('Capture timed out')))
      }, CAPTURE_TIMEOUT_MS)
      pendingCaptures.set(reqId, { resolve, reject, timer })
      post({ type: 'capture:request', reqId, opts: { pixelRatio: req.pixelRatio, backgroundColor: req.backgroundColor } })
    })
  }

  // In-flight Terminal commands. Same shape as captures — host allocates the
  // reqId, the iframe echoes it on 'eval:result' — but its OWN map, so a numeric
  // collision with captureSeq can never cross-match a reply to the wrong caller.
  const pendingEvals = new Map<
    number,
    { resolve: (r: WidgetEvalResult) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
  >()
  let evalSeq = 0
  // Deliberately longer than CAPTURE_TIMEOUT_MS: a terminal line legitimately
  // awaits a slow ctx.data.http or venue round trip, and the only cost of waiting
  // is a spinner. It exists so a never-settling promise (or a wedged frame) hands
  // the input back instead of locking it forever.
  const EVAL_TIMEOUT_MS = 30000

  function settleEval(reqId: number, fn: (p: NonNullable<ReturnType<typeof pendingEvals.get>>) => void) {
    const p = pendingEvals.get(reqId)
    if (!p) return
    clearTimeout(p.timer)
    pendingEvals.delete(reqId)
    fn(p)
  }

  /** Run one command inside the Terminal's sandbox. Repl bridges only. */
  function evaluate(source: string): Promise<WidgetEvalResult> {
    return new Promise<WidgetEvalResult>((resolve, reject) => {
      if (!isRepl()) {
        reject(new Error('evaluate() is only available on a mode:"repl" bridge'))
        return
      }
      if (!opts.iframe()?.contentWindow) {
        reject(new Error('Terminal is not running'))
        return
      }
      const reqId = ++evalSeq
      const timer = setTimeout(() => {
        settleEval(reqId, (p) => p.reject(new Error('Evaluation timed out')))
      }, EVAL_TIMEOUT_MS)
      pendingEvals.set(reqId, { resolve, reject, timer })
      // Named `source`, never `code`, so it can't be confused with the module
      // code an 'init' carries.
      post({ type: 'eval:request', reqId, source })
    })
  }

  // --- runtime metrics (Stats tab) ------------------------------------------
  //
  // Network is counted HERE, not in the sandbox: the CSP allows the widget no
  // direct egress, so every byte of ctx.data traffic crosses this bridge as a
  // data:request/response pair (plus data:tick for live streams). The sandbox
  // half of a probe (frame cost, loop lag, DOM/state footprint) travels over
  // 'perf:request' → 'perf:result'; both halves reset when a probe settles, so
  // consecutive probes are non-overlapping deltas. Element loads (images/tiles)
  // are counted sandbox-side — see resStats in sandbox.ts.
  const netStats = { reqs: 0, inBytes: 0, outBytes: 0, latMs: 0, latN: 0 }
  const netPending = new Map<number, { startedAt: number; method: string; venueId: string; outBytes: number }>()
  const pendingPerf = new Map<
    number,
    { resolve: (r: WidgetPerfProbe) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
  >()
  let perfSeq = 0
  // Short on purpose: a probe is answered synchronously by the sandbox's message
  // handler; if it hasn't come back in 3s the frame is wedged or gone, and the
  // sampler just skips the tick.
  const PERF_TIMEOUT_MS = 3000

  function settlePerf(reqId: number, fn: (p: NonNullable<ReturnType<typeof pendingPerf.get>>) => void) {
    const p = pendingPerf.get(reqId)
    if (!p) return
    clearTimeout(p.timer)
    pendingPerf.delete(reqId)
    fn(p)
  }

  function noteNetRequest(reqId: unknown, params: unknown, method?: string): void {
    if (typeof reqId !== 'number') return
    netStats.reqs++
    const outBytes = roughByteSize(params)
    netStats.outBytes += outBytes
    // Bounded like pendingDataCalls: a request that never gets answered must not
    // grow this map for the tab's lifetime.
    if (netPending.size > 256) netPending.clear()
    const meth = typeof method === 'string' && method ? method : 'data'
    netPending.set(reqId, {
      startedAt: performance.now(),
      method: meth,
      venueId: venueIdFromDataParams(meth, params),
      outBytes
    })
  }

  /** Pull one metrics delta from the live iframe (Stats tab sampler). */
  function perfProbe(): Promise<WidgetPerfProbe> {
    return new Promise<WidgetPerfProbe>((resolve, reject) => {
      if (!opts.iframe()?.contentWindow) {
        reject(new Error('Widget is not running'))
        return
      }
      const reqId = ++perfSeq
      const timer = setTimeout(() => {
        settlePerf(reqId, (p) => p.reject(new Error('Perf probe timed out')))
      }, PERF_TIMEOUT_MS)
      pendingPerf.set(reqId, { resolve, reject, timer })
      post({ type: 'perf:request', reqId })
    })
  }

  // Persisted runtime state: the widget posts the whole object on each setState;
  // we debounce the IndexedDB write so a flurry of updates collapses into one.
  let stateTimer: ReturnType<typeof setTimeout> | null = null
  let pendingState: Record<string, unknown> | null = null

  // ctx.glance — the summary the owner's native home screen widgets draw. Only
  // the owner's own copy publishes: the mobile private embed (it holds the
  // owner's token) or a widget on this account's canvas. Previews, public pages
  // and collab guests run the same code with no local record, so their set()
  // validates and resolves false without a request. The server checks ownership
  // again (404) — this only avoids asking.
  const glancePublisher = createGlancePublisher({
    send: async (glance) => {
      await $fetch('/api/widgets/glance', {
        method: 'POST',
        headers: mobileHeaders(),
        body: { widgetId: opts.widgetId(), glance }
      })
    }
  })

  async function canPublishGlance(): Promise<boolean> {
    if (mobileToken()) return true
    if (opts.inertEmbeds?.()) return false
    return !!(await getWidgetRecord(opts.widgetId()).catch(() => null))
  }
  function flushState() {
    if (stateTimer) {
      clearTimeout(stateTimer)
      stateTimer = null
    }
    if (pendingState) {
      // Surface a failed persist (e.g. quota exceeded) instead of dropping the
      // widget's runtime state silently into an unhandled rejection.
      setWidgetState(opts.widgetId(), pendingState).catch((err) => {
        console.warn('[nexow] failed to persist widget state', err)
      })
      pendingState = null
    }
  }

  function flushPendingState() {
    if (!mobileToken()) {
      flushState()
      return
    }
    if (stateTimer) {
      clearTimeout(stateTimer)
      stateTimer = null
    }
    const state = pendingState
    pendingState = null
    if (state) {
      persistMobileState(state).catch((err) => {
        console.warn('[nexow] failed to persist mobile widget state', err)
      })
    }
  }

  function clearSubs() {
    for (const entry of hostSubs.values()) {
      try {
        entry.unsub?.()
      } catch {
        // ignore
      }
    }
    hostSubs.clear()
  }

  function post(msg: Record<string, unknown>, transfer?: Transferable[]) {
    // FIRST CONTENT. The same choke point answers a second question: has this widget
    // actually been given anything to draw? A reply or a tick is the moment its
    // numbers exist — the moment a host standing a still image in for it can hand
    // over without cutting to an empty chart. An ERRORED reply counts: the widget
    // resolves into its own error/connect state, which is equally the real thing.
    if (!contentDelivered && CONTENT_REPLIES.has(String(msg.type))) {
      contentDelivered = true
      opts.onContent?.()
    }
    // One choke point for every data reply, which is what lets a call be recorded
    // on SUCCESS without each branch of 'data:request' having to say so — and, for
    // the same reason, where reply bytes and latency are metered for the Stats tab.
    if (msg.type === 'data:response' && typeof msg.reqId === 'number') {
      const track = pendingDataCalls.get(msg.reqId)
      settleDataCall(msg.reqId, msg.error === undefined)
      const pending = netPending.get(msg.reqId)
      const latMs = pending ? performance.now() - pending.startedAt : null
      const inBytes = msg.error === undefined ? roughByteSize(msg.result) : 0
      if (pending) {
        netPending.delete(msg.reqId)
        netStats.latMs += latMs ?? 0
        netStats.latN++
      }
      if (msg.error === undefined) netStats.inBytes += inBytes
      if (!isRepl()) {
        recordConnectorCall({
          at: Date.now(),
          venueId: track?.venueId || pending?.venueId || 'unknown',
          widgetId: opts.widgetId(),
          method: track?.method || pending?.method || 'data',
          ok: msg.error === undefined,
          latMs,
          inBytes,
          outBytes: pending?.outBytes ?? 0
        })
      }
      // The phone's connector journal: what this call reached and how it ended.
      if (mobileToken()) {
        mobileDiag({
          step: 'call',
          ok: msg.error === undefined,
          venue: track?.venueId || pending?.venueId,
          method: track?.method || pending?.method,
          latMs: latMs ?? undefined,
          detail: msg.error === undefined ? undefined : String(msg.error)
        })
      }
    } else if (msg.type === 'data:tick') {
      const entry = typeof msg.subId === 'number' ? hostSubs.get(msg.subId) : undefined
      const tickBytes = msg.error === undefined ? roughByteSize(msg.candle) : 0
      if (msg.error === undefined) netStats.inBytes += tickBytes
      if (!isRepl() && entry) {
        recordConnectorTick({
          venueId: entry.provider.id,
          widgetId: opts.widgetId(),
          bytes: tickBytes,
          ok: msg.error === undefined
        })
      }
      // A stream reports its first tick and every failure — not each tick, which
      // would flood the journal at one line per second.
      if (mobileToken() && typeof msg.subId === 'number') {
        const first = msg.error === undefined && !diagTicked.has(msg.subId)
        if (first) diagTicked.add(msg.subId)
        if (first || msg.error !== undefined) {
          mobileDiag({
            step: 'stream',
            ok: msg.error === undefined,
            venue: entry?.provider.id,
            detail: msg.error === undefined ? 'first tick' : String(msg.error)
          })
        }
      }
    }
    // `transfer` hands ArrayBuffers over instead of copying them (ctx.files bytes): a 40 MB
    // video read is one move, not a structured-clone copy.
    const win = opts.iframe()?.contentWindow
    if (transfer?.length) win?.postMessage({ __nexow: true, ...msg }, '*', transfer)
    else win?.postMessage({ __nexow: true, ...msg }, '*')
  }

  // ---- ctx.files (sandbox v44) --------------------------------------------------------
  // The widget's own uploaded files (~/widgets/assets). Paths are resolved against the tree
  // this frame is RUNNING; every write goes through ~/widgets/assetCommit on the running
  // version, and only where the host says writes are allowed (the owner's dashboard).
  function fileEntry(a: WidgetAsset) {
    return { path: a.displayPath, name: a.pointer.name, kind: a.pointer.kind, mime: a.pointer.mime, size: a.pointer.size }
  }

  function filesWriteRefusal(): string | null {
    return opts.filesWritable?.() ? null : 'ctx.files can only add or change files on the widget owner\'s own dashboard.'
  }

  /** The pointer path for a widget-chosen name: `report.csv` and `assets/report.csv` both
   *  land at `assets/report.csv.json`. */
  function savePointerPath(raw: string): string {
    const clean = raw.trim().replace(/^\.?\//, '')
    return assetPointerPath(clean.startsWith(`${ASSETS_DIR}/`) ? clean : `${ASSETS_DIR}/${clean}`)
  }

  async function addFilesToWidget(list: File[]): Promise<ReturnType<typeof fileEntry>[]> {
    const put: { path: string; pointer: AssetPointer }[] = []
    const tree = opts.files()
    for (const file of list) {
      const pointer = await putAsset(file, { name: file.name })
      const sameName = assetFiles(tree).find((x) => x.pointer.name === pointer.name)
      put.push({ path: sameName?.path ?? assetPathFor(pointer.name, pointer.ext, pointer.sha256), pointer })
    }
    if (!put.length) return []
    const result = await commitAssetChange(opts.widgetId(), { put })
    if (!result.files) {
      // Already there byte for byte (a re-pick): report them as they are.
      if (!result.error?.includes('nothing to save')) throw new Error(result.error ?? 'ctx.files: the files could not be added.')
    }
    const after = result.files ?? tree
    return put.flatMap((p) => {
      const a = findAsset(after, p.path)
      return a ? [fileEntry(a)] : []
    })
  }

  function handleFilesRequest(m: FilesRequestMessage) {
    const reqId = m.reqId
    const method = typeof m.method === 'string' ? m.method : ''
    const params = (m.params && typeof m.params === 'object' ? m.params : {}) as Record<string, unknown>
    const reply = (result: unknown, transfer?: Transferable[]) => post({ type: 'files:response', reqId, result }, transfer)
    const need = (p: unknown): WidgetAsset => {
      const path = typeof p === 'string' ? p.trim().replace(/^\.?\//, '') : ''
      const a = path ? findAsset(opts.files(), path) : null
      if (!a) {
        const have = assetFiles(opts.files()).map((x) => x.displayPath)
        throw new Error(`ctx.files: this widget has no file at "${path}".${have.length ? ` It has: ${have.join(', ')}.` : ''}`)
      }
      return a
    }
    Promise.resolve()
      .then(async () => {
        switch (method) {
          case 'list':
            return reply(assetFiles(opts.files()).map(fileEntry))
          case 'url': {
            const a = need(params.path)
            const url = await assetUrl(a.pointer)
            if (url && isFrameLoadableUrl(url)) return reply({ url })
            // A device copy (privacy mode) is a blob: URL of THIS origin, which the opaque
            // sandbox can't load — hand it the bytes and let it make its own.
            const bytes = await assetBytes(a.pointer)
            return reply({ bytes, mime: a.pointer.mime }, [bytes])
          }
          case 'read': {
            const a = need(params.path)
            const bytes = await assetBytes(a.pointer)
            return reply({ bytes, mime: a.pointer.mime, name: a.pointer.name }, [bytes])
          }
          case 'open': {
            const a = need(params.path)
            if (!opts.onOpenFile) throw new Error('ctx.files.open is not available here.')
            opts.onOpenFile(a.displayPath, params.edit === true)
            return reply(true)
          }
          case 'add': {
            const refusal = filesWriteRefusal()
            if (refusal) throw new Error(refusal)
            const list = Array.isArray(params.files) ? params.files.filter((f): f is File => f instanceof Blob && typeof (f as File).name === 'string') : []
            const usable = list.filter((f) => !!assetKindOf(f))
            if (list.length && !usable.length) throw new Error('ctx.files.pick: a widget holds images, video, MP3, PDF, Word and Excel files.')
            return reply(await addFilesToWidget(usable))
          }
          case 'save': {
            const refusal = filesWriteRefusal()
            if (refusal) throw new Error(refusal)
            const blob = params.blob instanceof Blob ? params.blob : null
            if (!blob) throw new Error('ctx.files.save needs the file contents (a Blob, ArrayBuffer or string).')
            const pointerPath = savePointerPath(typeof params.path === 'string' ? params.path : '')
            if (!isAssetPointerPath(pointerPath)) {
              throw new Error(`ctx.files.save: "${params.path}" must end in a file type a widget holds (.png, .jpg, .mp4, .pdf, .docx, .xlsx, .csv, …).`)
            }
            const display = assetDisplayPath(pointerPath)
            const ext = fileExtension(display)!
            const name = typeof params.name === 'string' && params.name.trim() ? params.name.trim() : display.split('/').pop()!
            const pointer = await putAsset(blob, { name, ext })
            const result = await commitAssetChange(opts.widgetId(), { put: [{ path: pointerPath, pointer }] })
            if (!result.files && !result.error?.includes('nothing to save')) throw new Error(result.error ?? 'ctx.files.save failed.')
            const a = findAsset(result.files ?? opts.files(), pointerPath)
            return reply(a ? fileEntry(a) : { path: display, name, kind: pointer.kind, mime: pointer.mime, size: pointer.size })
          }
          case 'remove': {
            const refusal = filesWriteRefusal()
            if (refusal) throw new Error(refusal)
            const a = need(params.path)
            const result = await commitAssetChange(opts.widgetId(), { remove: [a.path] })
            if (!result.files) throw new Error(result.error ?? 'ctx.files.remove failed.')
            return reply(true)
          }
          case 'dropTarget':
            opts.onFilesDropTarget?.(params.on === true)
            return reply(true)
          default:
            throw new Error(`Unknown ctx.files method: ${method}`)
        }
      })
      .catch((err) => {
        post({ type: 'files:response', reqId, error: err instanceof AssetStoreError || err instanceof Error ? err.message : String(err) })
      })
  }

  /** Tell the frame its files changed (ctx.files.onChange). */
  function postFilesChanged() {
    post({ type: 'files:changed', files: assetFiles(opts.files()).map(fileEntry) })
  }

  /** Files were dropped on this widget: add them, then tell the frame (ctx.files.onDrop). */
  async function dropFiles(list: File[]): Promise<void> {
    const refusal = filesWriteRefusal()
    if (refusal) throw new Error(refusal)
    const added = await addFilesToWidget(list.filter((f) => !!assetKindOf(f)))
    if (added.length) post({ type: 'files:dropped', files: added })
  }

  // Push the current theme into the live iframe so a recolor re-skins the running
  // widget (via ctx.onThemeChange) WITHOUT a rebuild. A no-op before the iframe
  // exists; the 'ready' handshake's init already carries the latest theme.
  function postTheme() {
    post({ type: 'theme:update', theme: opts.theme() })
  }

  function postEmbedResponse(reqId: unknown, result: unknown, error?: unknown) {
    post({ type: 'embed:response', reqId, ...(error === undefined ? { result } : { error }) })
  }

  function resolveEmbedParams(params: unknown): { url: string; title?: string } {
    const p = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>
    return {
      url: String(p.url ?? ''),
      title: typeof p.title === 'string' ? p.title : undefined
    }
  }

  function resolveCameraParams(params: unknown): { title?: string; facingMode?: 'user' | 'environment' } {
    const p = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>
    const facingMode = p.facingMode === 'environment' ? 'environment' : p.facingMode === 'user' ? 'user' : undefined
    return {
      title: typeof p.title === 'string' ? p.title : undefined,
      facingMode
    }
  }

  function resolvePcParams(params: unknown): { vmId: string; title?: string } {
    const p = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>
    return {
      vmId: typeof p.vmId === 'string' ? p.vmId : '',
      title: typeof p.title === 'string' ? p.title : undefined
    }
  }

  async function resolveCheckedWebEmbed(params: { url: string; title?: string }): Promise<EmbeddedMedia> {
    // The paid rung starts here, not at the buttons inside MediaEmbed: `ctx.embed.web`
    // is a door of its own, and a widget asking for a page is the same product as the
    // Insert web dialog asking for one. Media and camera embeds are deliberately NOT
    // gated — a chart with a YouTube explainer in it is not the feature being sold.
    // ...except for a widget holding the one free link-launch grant. That taste is
    // minted before creation (useSiteLaunchQuota) precisely so it can be honoured
    // here instead of landing the user a widget that only says "upgrade".
    if (!webAccess.allows('insert') && !siteQuota.granted(opts.widgetId())) {
      throw new Error(webAccess.lockedMessage('insert'))
    }
    const media = resolveWebEmbed(params.url, params)
    try {
      if (typeof window === 'undefined' || typeof fetch !== 'function') return media
      const check = await postJson<WebEmbedCheckResponse>('/api/embeds/web/check', { url: media.url })
      // The server followed the redirects for us, so `finalUrl` is a SECOND
      // untrusted URL and has to clear the same gate the original did —
      // otherwise a page that 302s to our own origin walks straight past
      // resolveWebEmbed above and still gets an allow-same-origin frame. A
      // refusal keeps the URL we already validated rather than failing the embed.
      let url = media.url
      if (typeof check.finalUrl === 'string' && check.finalUrl) {
        try {
          url = resolveWebEmbed(check.finalUrl, params).url
        } catch {
          url = media.url
        }
      }
      return {
        ...media,
        url,
        ...(check.embeddable === false && check.block ? { blocked: check.block } : {})
      }
    } catch (err) {
      console.warn('[nexow] web embed preflight failed; falling back to browser iframe', err)
      return media
    }
  }

  function handleEmbedRequest(m: EmbedRequestMessage) {
    if (m.method === 'media' || m.method === 'web' || m.method === 'camera' || m.method === 'pc' || m.method === 'phone' || m.method === 'file') {
      Promise.resolve()
        .then(async () => {
          const media =
            // One of the widget's own files, checked against the tree it is running —
            // the overlay (FileEmbed.vue) re-reads the pointer from the live tree, so the
            // path is all the sandbox gets to name.
            m.method === 'file' ? resolveFileEmbed(m.params, opts.files())
            : m.method === 'pc' ? resolvePcEmbed(resolvePcParams(m.params))
            : m.method === 'camera' ? resolveCameraEmbed(resolveCameraParams(m.params))
            // No gate and no server call here: the overlay itself asks the server for
            // a session, and THAT is where ownership and the plan are checked.
            : m.method === 'phone' ? resolvePhoneEmbed((m.params ?? {}) as { id?: unknown; title?: unknown })
            : m.method === 'web' ? (
                opts.inertEmbeds?.()
                  ? (() => {
                      const params = resolveEmbedParams(m.params)
                      return resolveWebEmbed(params.url, params)
                    })()
                  : await resolveCheckedWebEmbed(resolveEmbedParams(m.params))
              )
            : (() => {
                const params = resolveEmbedParams(m.params)
                return resolveMediaEmbed(params.url, params)
              })()
          opts.onEmbed(media)
          return media
        })
        .then((result) => postEmbedResponse(m.reqId, result))
        .catch((err) => {
          opts.onEmbed(null)
          postEmbedResponse(m.reqId, null, String(err?.message ?? err))
        })
      return
    }
    if (m.method === 'clear') {
      opts.onEmbed(null)
      postEmbedResponse(m.reqId, true)
      return
    }
    postEmbedResponse(m.reqId, null, `Unknown embed method: ${m.method}`)
  }

  // Each handler receives the validated message; the dispatch below picks one by
  // m.type. parseBridgeMessage() narrows/validates inbound messages at the seam,
  // so the map is keyed by the known BridgeMessageType union (a new message type
  // is a compile-time gap here) and an unknown/foreign message never reaches a
  // handler. Bodies keep their per-field casts — the seam guard is the win.
  const handlers: Record<BridgeMessageType, (m: any) => void> = {
    contextmenu(m) {
      const el = opts.iframe()
      const rect = el?.getBoundingClientRect()
      // The iframe-local coords arrive in its own (unscaled) CSS px; when the
      // content is zoomed the element is CSS-transformed, so getBoundingClientRect
      // is the visual (scaled) box. Recover the scale from visual vs. layout width
      // to place the menu where the click visually landed.
      const scale = el && el.offsetWidth ? (rect?.width ?? el.offsetWidth) / el.offsetWidth : 1
      opts.onContextMenu({
        x: (rect?.left ?? 0) + Number(m.x) * scale,
        y: (rect?.top ?? 0) + Number(m.y) * scale
      })
    },
    'site:open'(m) {
      // No writable canvas here (public route, preview tile, thumbnail stage) —
      // drop it, leaving links as inert as they are today. inertEmbeds() marks
      // exactly those hosts, and they must never mutate anyone's dashboard.
      if (!opts.onOpenSite || opts.inertEmbeds?.()) return
      const el = opts.iframe()
      const rect = el?.getBoundingClientRect()
      // Same zoom recovery as contextmenu above, applied to the SIZE as well as the
      // origin: we morph a card out of this rect, so a zoomed widget's link has to
      // report the box the user actually sees.
      const scale = el && el.offsetWidth ? (rect?.width ?? el.offsetWidth) / el.offsetWidth : 1
      opts.onOpenSite({
        href: String(m.href ?? ''),
        text: String(m.text ?? ''),
        alt: !!m.alt,
        rect: {
          x: (rect?.left ?? 0) + Number(m.x) * scale,
          y: (rect?.top ?? 0) + Number(m.y) * scale,
          w: Math.max(1, Number(m.w) * scale),
          h: Math.max(1, Number(m.h) * scale)
        }
      })
    },
    focus() {
      opts.onFocus()
    },
    keydown(m) {
      opts.onShortcutKey({
        key: String(m.key ?? ''),
        code: String(m.code ?? ''),
        altKey: !!m.altKey,
        shiftKey: !!m.shiftKey,
        metaKey: !!m.metaKey,
        ctrlKey: !!m.ctrlKey,
        isComposing: false,
        keyCode: 0
      })
    },
    log(m) {
      const level = m.level === 'warn' || m.level === 'error' ? m.level : 'log'
      opts.onLog({ level, message: String(m.message ?? ''), time: Date.now() })
    },
    error(m) {
      // Boot/uncaught failure surfaced by the iframe's showError().
      opts.onLog({ level: 'error', message: String(m.message ?? ''), time: Date.now() })
    },
    ready() {
      // A fresh document has shown nothing and asked for nothing yet.
      contentAsked = false
      contentDelivered = false
      // Fresh document — drop any stale subscriptions and boot the widget. Also
      // reset the tracked connection usage so it re-accumulates against the code
      // this document is booting (a regeneration may use different venues); the
      // static scan still covers venues the fresh boot hasn't requested yet.
      clearSubs()
      // A widget that boots while its screen is off (dashboard mounts every
      // screen's widgets) missed the 'data:pause' sent before its document
      // existed — replay it so the fresh sandbox parks animation immediately.
      if (dataPaused) post({ type: 'data:pause' })
      // The fresh document's handler registries start empty, so its first
      // room handler will re-send room:subscribe — mirror that by leaving.
      roomWanted = false
      leaveRoomChannel()
      // Likewise the app channels (the fresh document's handler map is empty),
      // and the cached deployment target: a document rebuilt after a redeploy
      // must not keep calling the previous one.
      appWanted.clear()
      appPresenceWanted.clear()
      appPublishWanted.clear()
      releaseAllAppChannels()
      appTargetPromise = null
      appMemberPromise = null
      backendMissLogged = false
      opts.onEmbed(null)
      // Both of the following are WIDGET-identity operations, so a Terminal frame
      // must sit them out: clearing would wipe the widget's connection chips just
      // because the user opened the Logs tab, and registering would route Wire
      // deliveries into the console instead of the widget.
      if (!isRepl()) {
        widgetConn.clear(opts.widgetId())
        // (Re)register this frame with the routing hub so Wires can deliver into it.
        // The hub keys a widget to a SET of frames, so the registration must be
        // dropped by IDENTITY — dropping every frame of the widget id would kill the
        // canvas instance the moment a second view of the same widget (the Stats tab's
        // live preview) went away. A frame swap re-handshakes, so release the previous
        // registration first rather than leaving a dead frame in the set.
        unregisterBus?.()
        unregisterBus = bus.registerBridge(opts.widgetId(), (topic, payload, trace) =>
          post({ type: 'bus:deliver', topic, payload, trace })
        )
      }
      // Load persisted runtime state BEFORE booting so the widget's first render
      // can restore its last selection. registerBridge above stays synchronous;
      // only the init post is deferred by the (fast) state read. Failures fall
      // back to empty state so the widget always boots. A frame swap re-fires
      // 'ready', re-reading the same widgetId — that's the best-effort restore
      // across code regenerations.
      Promise.resolve()
        .then(() => readInitialWidgetState())
        .catch(() => ({}))
        .then((state) => {
          // Link HERE, on the host: the frame receives module URLs and (for a
          // multi-file widget) an import map, never raw source. A link failure is
          // posted as `linkError` so boot() throws it into the SAME showError() path a
          // runtime error takes — which gets the red panel, the Logs tab entry, and
          // correct 'boot-error' classification in the pre-publish smoke test for free.
          // This bridge only ever hosts 'widget' or 'repl' frames — a Wire has its own
          // host (LinksRuntime) and links there — so the link mode never applies here.
          const mode = opts.mode?.() ?? 'widget'
          const linked = linkWidgetFiles(opts.files(), 'widget')
          return post({
            type: 'init',
            mode,
            ...(linked.ok
              ? { entryUrl: linked.linked.entryUrl, ...(linked.linked.imports ? { imports: linked.linked.imports } : {}) }
              : { linkError: linked.error }),
            theme: opts.theme(),
            state,
            user: currentWidgetUser(),
            // Absolute origin the iframe (opaque origin, no allow-same-origin) needs
            // to build a same-origin proxy URL for ctx.image()/ctx.video() — a
            // relative path cannot resolve inside the sandboxed srcdoc document.
            appOrigin: import.meta.client ? window.location.origin : ''
          })
        })
    },
    'boot:done'() {
      opts.onBooted?.()
    },
    'bus:emit'(m) {
      // The widget broadcast a semantic event — route it through any Wires. A `trace`
      // means the widget emitted this while handling a delivery, so it continues that
      // propagation instead of opening a new one.
      const trace = typeof m.trace === 'string' && m.trace ? m.trace : undefined
      bus.publish(opts.widgetId(), String(m.topic), m.payload, trace)
    },
    'state:set'(m) {
      // The widget called ctx.setState — debounce the persist (~300ms) so rapid
      // updates collapse into a single IndexedDB write.
      pendingState = (m.state && typeof m.state === 'object' ? m.state : {}) as Record<string, unknown>
      if (stateTimer) clearTimeout(stateTimer)
      stateTimer = setTimeout(() => {
        stateTimer = null
        flushPendingState()
      }, 300)
    },
    'embed:request'(m) {
      handleEmbedRequest(m)
    },
    'files:request'(m) {
      handleFilesRequest(m)
    },
    'store:request'(m) {
      // ctx.store — durable per-widget KV. Values are structured-cloned through
      // JSON to strip prototypes/functions from untrusted widget code.
      const reqId = m.reqId
      const method = typeof m.method === 'string' ? m.method : ''
      const key = typeof m.key === 'string' ? m.key : ''
      Promise.resolve()
        .then(async (): Promise<unknown> => {
          const widgetId = opts.widgetId()
          if (mobileToken()) {
            seedMobileStore()
            if (method === 'list') {
              const result = await mobileStoreRequest('list')
              if (Array.isArray(result)) {
                mobileStore.clear()
                for (const item of result as WidgetDataItem[]) {
                  if (item && typeof item.key === 'string') mobileStore.set(item.key, cloneJson(item))
                }
              }
              return [...mobileStore.values()].map((item) => ({ key: item.key, value: item.value, updatedAt: item.updatedAt }))
            }
            if (!key || key.length > 200) throw new Error('ctx.store: a key (string, ≤200 chars) is required')
            if (method === 'get') {
              if (mobileStore.has(key)) return mobileStore.get(key)?.value ?? null
              const result = await mobileStoreRequest('get', key)
              return result ?? null
            }
            if (method === 'delete') {
              await mobileStoreRequest('delete', key)
              mobileStore.delete(key)
              return true
            }
            if (method === 'put') {
              const value = storeValueCopy(m.value)
              await mobileStoreRequest('put', key, value)
              mobileStore.set(key, { widgetId, key, value, updatedAt: Date.now() })
              return true
            }
            throw new Error(`ctx.store: unknown method '${method}'`)
          }
          if (method === 'list') {
            return (await listWidgetData(widgetId)).map((item) => ({ key: item.key, value: item.value, updatedAt: item.updatedAt }))
          }
          if (!key || key.length > 200) throw new Error('ctx.store: a key (string, ≤200 chars) is required')
          if (method === 'get') return (await getWidgetDataItem(widgetId, key))?.value ?? null
          if (method === 'delete') {
            await deleteWidgetDataItem(widgetId, key)
            return true
          }
          if (method === 'put') {
            const value = storeValueCopy(m.value)
            await putWidgetDataItem({ widgetId, key, value, updatedAt: Date.now() })
            return true
          }
          throw new Error(`ctx.store: unknown method '${method}'`)
        })
        .then((result) => post({ type: 'store:response', reqId, result }))
        .catch((err) => post({ type: 'store:response', reqId, error: String((err as Error)?.message ?? err) }))
    },
    'glance:request'(m) {
      const reqId = m.reqId
      const method = typeof m.method === 'string' ? m.method : ''
      Promise.resolve()
        .then(async (): Promise<boolean> => {
          if (method === 'set') {
            const check = normalizeGlance(m.payload)
            if (!check.ok) throw new Error(check.error)
            if (!(await canPublishGlance())) return false
            return glancePublisher.set(m.payload)
          }
          if (method === 'clear') {
            if (!(await canPublishGlance())) return false
            return glancePublisher.clear()
          }
          throw new Error(`ctx.glance: unknown method '${method}'`)
        })
        .then((result) => post({ type: 'glance:response', reqId, result }))
        .catch((err) => post({ type: 'glance:response', reqId, error: String((err as Error)?.message ?? err) }))
    },
    'usage:request'(m) {
      // ctx.usage — cross-player data for a PUBLISHED widget (the leaderboard
      // channel). Resolved against the widget's LINEAGE id, not its per-canvas
      // widgetId, so every install of the same widget shares one dataset (see
      // app/widgets/lineage.ts). The RPCs re-verify the lineage is actually
      // published server-side; the lookup here just short-circuits the common
      // "not a published widget" case without a round trip.
      const reqId = m.reqId
      const method = typeof m.method === 'string' ? m.method : ''
      Promise.resolve()
        .then(async (): Promise<unknown> => {
          const lineageId = await resolveOwnLineage()
          if (!lineageId) return method === 'list' ? [] : false

          if (method === 'record') {
            const raw = m.params && typeof m.params === 'object' ? m.params : {}
            let payload: Record<string, unknown>
            try {
              payload = JSON.parse(JSON.stringify(raw))
            } catch {
              throw new Error('ctx.usage.record: data must be JSON-serializable')
            }
            const { data: ok, error } = await supabase.rpc('record_widget_usage', {
              p_lineage_id: lineageId,
              p_data: payload as unknown as Json
            })
            if (error) throw new Error(error.message)
            return !!ok
          }

          if (method === 'list') {
            const params = m.params as { limit?: unknown } | undefined
            const limit = typeof params?.limit === 'number' ? params.limit : undefined
            const { data: rows, error } = await supabase.rpc('widget_usage_list', {
              p_lineage_id: lineageId,
              p_limit: limit
            })
            if (error) throw new Error(error.message)
            return (rows ?? []).map((r) => ({
              userId: r.user_id,
              username: r.username,
              name: r.display_name,
              avatarUrl: r.avatar_url,
              data: (r.data ?? {}) as Record<string, unknown>,
              updatedAt: new Date(r.updated_at).getTime()
            }))
          }

          throw new Error(`ctx.usage: unknown method '${method}'`)
        })
        .then((result) => post({ type: 'usage:response', reqId, result }))
        .catch((err) => post({ type: 'usage:response', reqId, error: String((err as Error)?.message ?? err) }))
    },
    'scores:request'(m) {
      // ctx.scores — a mini-game's world leaderboard (0174, ~/widgets/scores).
      // Every expected state resolves (ok:false / available:false), never
      // rejects: a game must keep running when the board cannot be reached.
      // Inside the app's WebView there is no cookie session, so the request goes
      // to the app, which calls the same RPCs with its own session and queues
      // offline scores; in a browser it is a plain RPC.
      const reqId = m.reqId
      const method = typeof m.method === 'string' ? m.method : ''
      const params = (m.params && typeof m.params === 'object' ? m.params : {}) as Record<string, unknown>
      const period = normalizePeriod(params.period)
      Promise.resolve()
        .then(async (): Promise<ScoreSubmitResult | ScoreBoard> => {
          if (method !== 'submit' && method !== 'board') throw new Error(`ctx.scores: unknown method '${method}'`)
          const game = await resolveScoresGame()
          if (method === 'submit') {
            const score = normalizeScore(params.score)
            if (score === null) return { ok: false, reason: 'invalid' }
            if (!game) return { ok: false, reason: 'unavailable' }
            const app = mobileScoresTransport()
            if (app) return parseSubmit(await app({ method: 'submit', game, score }))
            if (!auth.isAuthenticated.value) return { ok: false, reason: 'signed_out' }
            const { data, error } = await supabase.rpc('submit_game_score', { p_game: game, p_score: score })
            if (error) return { ok: false, reason: 'unavailable' }
            return parseSubmit(data)
          }
          if (!game) return emptyBoard(period)
          const limit = normalizeLimit(params.limit)
          const app = mobileScoresTransport()
          if (app) {
            const raw = await app({ method: 'board', game, period, limit })
            if (!raw) return emptyBoard(period)
            const viewer = (raw as { viewer?: unknown }).viewer
            return parseBoard(raw, typeof viewer === 'string' ? viewer : null, period)
          }
          const { data, error } = await supabase.rpc('game_scores_board', { p_game: game, p_period: period, p_limit: limit })
          if (error) return emptyBoard(period)
          return parseBoard(data, auth.isAuthenticated.value ? auth.userId.value ?? null : null, period)
        })
        .then((result) => post({ type: 'scores:response', reqId, result }))
        .catch((err) => post({ type: 'scores:response', reqId, error: String((err as Error)?.message ?? err) }))
    },
    'api:request'(m) {
      // ctx.api — call a published widget API with the VIEWER's session.
      //
      // The sandbox cannot make this call itself: with no allow-same-origin its
      // requests reach us as `Origin: null` carrying no cookies, so every
      // authenticated tier refuses them. So the host makes it here.
      //
      // THE SECURITY PROPERTY: widget code sends PATH PARTS, never a URL. This
      // handler builds the address from four validated segments under
      // /<username>/api/widgets/, so a widget cannot aim the viewer's session at
      // /api/vault/list, at another app route, or at a third-party host. Anything
      // that does not parse into exactly those parts is refused before a fetch.
      const reqId = m.reqId
      const method = typeof m.method === 'string' ? m.method : ''
      const params = (m.params && typeof m.params === 'object' ? m.params : {}) as Record<string, unknown>

      Promise.resolve()
        .then(async (): Promise<unknown> => {
          if (method === 'info') {
            const lineageId = await resolveOwnLineage()
            if (!lineageId) return { enabled: false, endpoints: [] }
            const { data } = await (supabase.rpc as unknown as (
              fn: string, args: Record<string, unknown>
            ) => PromiseLike<{ data: unknown }>)('widget_api_info', { p_lineage: lineageId })
            return data ?? { enabled: false, endpoints: [] }
          }

          const isSelf = method === 'self' || method === 'selfPost'
          const isPost = method === 'post' || method === 'selfPost'
          if (!isSelf && method !== 'get' && method !== 'post') {
            throw new Error(`ctx.api: unknown method '${method}'`)
          }

          const raw = String(params.path ?? '').trim().replace(/^\/+|\/+$/g, '')
          const parts = raw.split('/').filter(Boolean)

          // A self call names 'controller/endpoint'; a foreign one names
          // 'user/widget/controller/endpoint'. Any other shape is refused.
          let segments: string[]
          if (isSelf) {
            if (parts.length !== 2) {
              throw new Error("ctx.api.self: path must be '<controller>/<endpoint>'")
            }
            const lineageId = await resolveOwnLineage()
            if (!lineageId) throw new Error('ctx.api.self: this widget has no published API')
            const { data } = await (supabase.rpc as unknown as (
              fn: string, args: Record<string, unknown>
            ) => PromiseLike<{ data: unknown }>)('widget_api_info', { p_lineage: lineageId })
            const info = data as { enabled?: boolean; slug?: string; ownerUsername?: string } | null
            if (!info?.enabled || !info.slug || !info.ownerUsername) {
              throw new Error('ctx.api.self: this widget has no published API')
            }
            segments = [info.ownerUsername, info.slug, parts[0]!, parts[1]!]
          } else {
            if (parts.length !== 4) {
              throw new Error("ctx.api: path must be '<user>/<widget>/<controller>/<endpoint>'")
            }
            segments = parts
          }

          // Every segment re-validated against the shapes the route itself
          // accepts. A segment carrying '..', a slash or an encoded one cannot
          // survive this, so the built path cannot escape the namespace.
          const USERNAME = /^[a-z0-9_]{3,24}$/
          const SLUG = /^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$/
          const [user, widget, controller, endpoint] = segments as [string, string, string, string]
          if (!USERNAME.test(user.toLowerCase())) throw new Error('ctx.api: bad username in path')
          for (const seg of [widget, controller, endpoint]) {
            if (!SLUG.test(seg.toLowerCase())) throw new Error('ctx.api: bad path segment')
          }

          const url = `/${user.toLowerCase()}/api/widgets/${widget.toLowerCase()}`
            + `/${controller.toLowerCase()}/${endpoint.toLowerCase()}`

          const body = params.body && typeof params.body === 'object' ? params.body : {}
          const query = params.params && typeof params.params === 'object'
            ? (params.params as Record<string, unknown>)
            : {}

          const search = new URLSearchParams()
          for (const [k, v] of Object.entries(query)) {
            if (v === undefined || v === null || typeof v === 'object') continue
            search.set(k, String(v))
          }
          const qs = search.toString()

          // Same-origin, so the viewer's session cookie rides along — which is
          // the whole reason this goes through the host. A public endpoint works
          // signed out too; the route decides.
          const res = await fetch(isPost || qs === '' ? url : `${url}?${qs}`, {
            method: isPost ? 'POST' : 'GET',
            ...(isPost
              ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
              : {})
          })
          const text = await res.text()
          let parsed: unknown = text
          try {
            parsed = JSON.parse(text)
          } catch {
            // Not JSON — an error page. Handed back as text rather than thrown,
            // so widget code can render what the API actually said.
          }
          if (!res.ok) {
            const message = (parsed && typeof parsed === 'object'
              && 'statusMessage' in (parsed as Record<string, unknown>))
              ? String((parsed as Record<string, unknown>).statusMessage)
              : `Request failed (${res.status})`
            throw new Error(message)
          }
          return parsed
        })
        .then((result) => post({ type: 'api:response', reqId, result }))
        .catch((err) => post({ type: 'api:response', reqId, error: String((err as Error)?.message ?? err) }))
    },
    'room:request'(m) {
      // ctx.room — the shared live board of a PUBLIC widget, keyed to its
      // LINEAGE (like ctx.usage). Contract: every expected no-op (no lineage,
      // room off, outside the audience, consent declined) resolves
      // false/[]/null rather than rejecting. The server RPCs and RLS re-verify
      // everything; the checks here only short-circuit round trips.
      const reqId = m.reqId
      const method = typeof m.method === 'string' ? m.method : ''
      const params = (m.params && typeof m.params === 'object' ? m.params : {}) as Record<string, unknown>
      Promise.resolve()
        .then(async (): Promise<unknown> => {
          const lineageId = await resolveRoomLineage()
          if (!lineageId) {
            if (method === 'list' || method === 'members') return []
            if (method === 'get') return null
            if (method === 'info') return { enabled: false, audience: null, canJoin: false } satisfies WidgetRoomInfo
            if (method === 'put' || method === 'delete' || method === 'send') return false
            throw new Error(`ctx.room: unknown method '${method}'`)
          }
          if (method === 'info') {
            const info = await fetchRoomInfo(lineageId)
            return { enabled: info.enabled, audience: info.audience, canJoin: info.canJoin } satisfies WidgetRoomInfo
          }
          if (method === 'get') {
            const key = typeof params.key === 'string' ? params.key : ''
            if (!key || key.length > 200) return null
            const { data } = await supabase
              .from('widget_room_items')
              .select('key, value, author_id, updated_at')
              .eq('lineage_id', lineageId)
              .eq('key', key)
              // Tombstones are removals awaiting purge — a deleted key reads
              // as absent, exactly as a hard delete would have.
              .eq('deleted', false)
              .maybeSingle()
            return data ? roomItemOf(data) : null
          }
          if (method === 'list') {
            const prefix = typeof params.prefix === 'string' ? params.prefix : ''
            const limitRaw = typeof params.limit === 'number' ? Math.floor(params.limit) : 100
            const limit = Math.max(1, Math.min(200, limitRaw || 100))
            let q = supabase
              .from('widget_room_items')
              .select('key, value, author_id, updated_at')
              .eq('lineage_id', lineageId)
              .eq('deleted', false)
            // Prefix as a key-range scan — served by the primary key index.
            if (prefix) q = q.gte('key', prefix).lt('key', prefix + '\uffff')
            const { data } = await q.order('key', { ascending: true }).limit(limit)
            return (data ?? []).map(roomItemOf)
          }
          if (method === 'put') {
            const key = typeof params.key === 'string' ? params.key : ''
            if (!key || key.length > 200) return false
            let value: unknown
            try {
              value = JSON.parse(JSON.stringify(params.value ?? null))
            } catch {
              return false
            }
            if (!(await ensureRoomConsent(lineageId))) return false
            const { data: ok, error } = await supabase.rpc('widget_room_put', {
              p_lineage: lineageId,
              p_key: key,
              p_value: value as Json
            })
            // A rate-limited or refused write is an expected false, not a throw.
            return !error && !!ok
          }
          if (method === 'delete') {
            const key = typeof params.key === 'string' ? params.key : ''
            if (!key) return false
            if (!(await ensureRoomConsent(lineageId))) return false
            const { data: ok, error } = await supabase.rpc('widget_room_delete', {
              p_lineage: lineageId,
              p_key: key
            })
            return !error && !!ok
          }
          if (method === 'send') {
            const event = typeof params.event === 'string' ? params.event : ''
            if (!event) return false
            let payload: unknown
            try {
              payload = params.payload === undefined ? undefined : JSON.parse(JSON.stringify(params.payload))
            } catch {
              return false
            }
            // Ephemeral events need a live channel. While the widget's screen
            // is off (or after it closed) there is deliberately none — a timer
            // that keeps sending must not drag the viewer back into the roster.
            if (roomPaused || roomDisposed) return false
            if (!(await ensureRoomConsent(lineageId))) return false
            const handle = joinRoomChannel(lineageId)
            return handle ? handle.send(event, payload, currentWidgetUser()) : false
          }
          if (method === 'members') {
            if (roomPaused || roomDisposed) return []
            const info = await fetchRoomInfo(lineageId)
            if (!info.enabled || !info.canJoin) return []
            const handle = joinRoomChannel(lineageId)
            // Wait briefly for the first presence sync: reading the roster
            // synchronously right after joining would always answer [].
            return handle ? await handle.roster() : []
          }
          throw new Error(`ctx.room: unknown method '${method}'`)
        })
        .then((result) => post({ type: 'room:response', reqId, result }))
        .catch((err) => post({ type: 'room:response', reqId, error: String((err as Error)?.message ?? err) }))
    },
    'room:subscribe'() {
      // The widget registered its first room handler — start realtime
      // deliveries. Passive (no consent needed to LISTEN: RLS decides what the
      // subscriber may receive); presence-tracking still waits for the grant.
      roomWanted = true
      if (roomPaused || roomDisposed) return
      void resolveRoomLineage().then(async (lineageId) => {
        if (!lineageId || !roomWanted || roomPaused || roomDisposed || roomHandle) return
        const info = await fetchRoomInfo(lineageId)
        if (!info.enabled || !info.canJoin) return
        if (!roomWanted || roomPaused || roomDisposed) return
        joinRoomChannel(lineageId)
      })
    },
    'room:unsubscribe'() {
      roomWanted = false
      leaveRoomChannel()
    },
    'backend:call'(m) {
      // ctx.backend.call — one named route of the widget's OWN backend, called
      // through /api/widgets/apps/call with the viewer's session (the sandbox
      // has no cookies; same reason ctx.api lives here). The widget names the
      // ROUTE only: which deployment answers is the host's decision.
      //
      // Reply envelope (plan C3): `{ ok:true, result }` resolves — including a
      // null result for the environmental states (signed out, nothing deployed,
      // the route refused this viewer); `{ ok:false, error }` rejects in the
      // sandbox with the backend's own message, so an author bug reaches the
      // Logs tab. A network/HTTP failure is a rejection too ('backend
      // unreachable'): the widget asked and got no answer, which it must render.
      const reqId = m.reqId
      const name = typeof m.name === 'string' ? m.name.trim() : ''
      Promise.resolve()
        .then(async (): Promise<BridgeReply> => {
          if (!name || name.length > 64) return { ok: false, error: 'ctx.backend.call: a route name is required' }
          if (!auth.isAuthenticated.value) return { ok: true, result: null }
          const t = await resolveAppTarget()
          if (!t.deploymentId || !t.lineageId) {
            noteBackendMissing('ctx.backend.call', name)
            return { ok: true, result: null }
          }
          let input: unknown = null
          try {
            input = m.input === undefined ? null : JSON.parse(JSON.stringify(m.input))
          } catch {
            return { ok: false, error: 'ctx.backend.call: input must be JSON-serializable' }
          }
          let raw: unknown
          try {
            raw = await appPost('/api/widgets/apps/call', { lineageId: t.lineageId, target: t.target, name, input })
          } catch {
            return UNREACHABLE_REPLY
          }
          // A row exists but is paused or failed: the route answers null all the same.
          if ((raw as { reason?: unknown } | null)?.reason === 'notDeployed') noteBackendMissing('ctx.backend.call', name)
          return backendReply(raw)
        })
        .catch((): BridgeReply => UNREACHABLE_REPLY)
        .then((reply) => post({ type: 'backend:response', reqId, ...reply }))
    },
    'app:request'(m) {
      // ctx.app — membership. `target` never leaves the host; me/join/members go
      // to /api/widgets/apps/* with the viewer's session. Environmental states
      // resolve null/false/[]; a failed request rejects as unreachable.
      const reqId = m.reqId
      const method = typeof m.method === 'string' ? m.method : ''
      const params = (m.params && typeof m.params === 'object' ? m.params : {}) as Record<string, unknown>
      Promise.resolve()
        .then(async (): Promise<BridgeReply> => {
          if (method !== 'me' && method !== 'join' && method !== 'members' && method !== 'target') {
            return { ok: false, error: `ctx.app: unknown method '${method}'` }
          }
          const t = await resolveAppTarget()
          if (method === 'target') {
            const info: WidgetAppTargetInfo = { target: t.target, deploymentId: t.deploymentId, live: t.live }
            return { ok: true, result: info }
          }
          const empty: BridgeReply = { ok: true, result: method === 'members' ? [] : method === 'join' ? false : null }
          if (!auth.isAuthenticated.value || !t.deploymentId || !t.lineageId) return empty
          const base = { lineageId: t.lineageId, target: t.target }
          if (method === 'me') {
            return { ok: true, result: appMeFromResponse(await appPost('/api/widgets/apps/me', base)) }
          }
          if (method === 'join') {
            if (roomDisposed) return empty
            if (!(await ensureAppJoinConsent(t))) return empty
            if (roomDisposed) return empty
            const raw = await appPost('/api/widgets/apps/join', base) as { ok?: unknown } | null
            const joined = raw?.ok === true
            if (joined) {
              // A new member: the cached "not a member" answer is stale, and any
              // roster the frame asked for before joining can start now.
              appMemberPromise = null
              for (const channel of appPresenceWanted) {
                if (!appPresenceLive.has(channel)) void startPresence(channel)
              }
            }
            return { ok: true, result: joined }
          }
          // members
          const limit = typeof params.limit === 'number' && Number.isFinite(params.limit)
            ? Math.max(1, Math.min(200, Math.floor(params.limit)))
            : undefined
          const rows = await appPost('/api/widgets/apps/members', limit ? { ...base, limit } : base)
          return { ok: true, result: appMembersFromResponse(rows) }
        })
        .catch((): BridgeReply => UNREACHABLE_REPLY)
        .then((reply) => post({ type: 'app:response', reqId, ...reply }))
    },
    'db:query'(m) {
      // ctx.db.query — a bounded read of one app collection, run as an RLS-gated
      // select through the viewer's OWN Supabase client (no Nitro route, no
      // token): the collection's `read` policy decides what comes back. The DSL
      // is planned client-side first — a non-equality operator or a bad field is
      // a PROGRAM error (reject with the fix), not an empty page.
      const reqId = m.reqId
      Promise.resolve()
        .then(async (): Promise<BridgeReply> => {
          const planned = planDbQuery(m.collection, m.q)
          if (!planned.ok) return { ok: false, error: planned.error }
          const { plan } = planned
          if (!auth.isAuthenticated.value) return { ok: true, result: EMPTY_DB_PAGE }
          const t = await resolveAppTarget()
          if (!t.deploymentId) {
            noteBackendMissing('ctx.db.query', plan.collection)
            return { ok: true, result: EMPTY_DB_PAGE }
          }
          // widget_app_rows is not in the generated Database types yet (its
          // migration lands with the server half); a minimal builder shape
          // keeps this honest without `any`.
          interface RowsQuery {
            eq: (col: string, v: unknown) => RowsQuery
            contains: (col: string, v: unknown) => RowsQuery
            order: (col: string, o: { ascending: boolean }) => RowsQuery
            range: (from: number, to: number) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>
          }
          const table = (supabase as unknown as { from: (t: string) => { select: (cols: string) => RowsQuery } })
            .from('widget_app_rows')
          let q = table
            .select('id, data, created_by, created_at, updated_at')
            .eq('deployment_id', t.deploymentId)
            .eq('collection', plan.collection)
            .eq('deleted', false)
          for (const [field, value] of plan.eq) q = q.contains('data', { [field]: value })
          q = plan.sort ? q.order(plan.sort.column, { ascending: plan.sort.ascending }) : q.order('created_at', { ascending: false })
          const { data, error } = await q.range(plan.offset, plan.offset + plan.limit - 1)
          if (error) return { ok: false, error: error.message }
          return { ok: true, result: pageFromRows(data, plan) }
        })
        .catch((err): BridgeReply => ({ ok: false, error: String((err as Error)?.message ?? err) }))
        .then((reply) => post({ type: 'db:response', reqId, ...reply }))
    },
    'realtime:subscribe'(m) {
      // The widget registered its FIRST handler for a channel — acquire the
      // private per-(deployment, channel) topic. Passive: no consent to LISTEN,
      // RLS on realtime.messages decides what the socket may receive. An
      // undeclared channel is dropped here so a typo never opens a socket.
      const channel = m.channel
      if (!isValidChannelName(channel)) return
      const declared = declaredChannels()
      if (declared && !declared.has(channel)) return
      appWanted.add(channel)
      void acquireAppChannel(channel)
    },
    'realtime:unsubscribe'(m) {
      const channel = m.channel
      if (!isValidChannelName(channel)) return
      appWanted.delete(channel)
      if (!appChannelWanted(channel)) releaseAppChannel(channel)
    },
    'realtime:publish'(m) {
      // ctx.realtime.publish — a member's own event, sent on the same private
      // socket subscribe uses (acquired for this document if it is not held
      // yet), so the 0166 insert policy is what admits it server-side. The
      // envelope's `from` is this viewer's id: a claim, the room precedent.
      // Reply: true when sent; false (resolve) when it did not apply — signed
      // out, nothing deployed, not a member, a channel not open to members, a
      // paused widget, a socket that never joined; ok:false (reject) for a bad
      // event name or payload.
      const reqId = m.reqId
      const channel = m.channel
      const no: BridgeReply = { ok: true, result: false }
      Promise.resolve()
        .then(async (): Promise<BridgeReply> => {
          const checked = checkAppPublish(m.event, m.payload)
          if (!checked.ok) return { ok: false, error: checked.error }
          if (!isValidChannelName(channel) || !membersMayPublish(manifestChannels(), channel)) return no
          if (!auth.isAuthenticated.value || roomDisposed || roomPaused) return no
          const t = await resolveAppTarget()
          if (!t.deploymentId || !t.lineageId) return no
          const me = await resolveAppMember(t)
          if (!me || roomDisposed || roomPaused) return no
          appPublishWanted.add(channel)
          const handle = await acquireAppChannel(channel)
          if (!handle) return no
          return { ok: true, result: await handle.send(m.event as string, checked.payload, me.id) }
        })
        .catch((): BridgeReply => no)
        .then((reply) => post({ type: 'realtime:response', reqId, ...reply }))
    },
    'realtime:presence'(m) {
      // The widget registered its FIRST roster handler for a channel. Wanted
      // even when it cannot apply yet (not a member): startPresence answers []
      // and a later join or resume re-evaluates it.
      const channel = m.channel
      if (!isValidChannelName(channel)) return
      const declared = declaredChannels()
      if (declared && !declared.has(channel)) {
        post({ type: 'realtime:roster', channel, members: [] })
        return
      }
      appPresenceWanted.add(channel)
      void startPresence(channel)
    },
    'realtime:unpresence'(m) {
      const channel = m.channel
      if (!isValidChannelName(channel)) return
      appPresenceWanted.delete(channel)
      appPresenceLive.delete(channel)
      appHandles.get(channel)?.untrack()
      if (!appChannelWanted(channel)) releaseAppChannel(channel)
    },
    'wallet:request'(m) {
      // ctx.wallet — every path is consent-gated in HOST chrome: a one-time
      // per-widget grant for the address, an approval modal for every transfer.
      const reqId = m.reqId
      const method = typeof m.method === 'string' ? m.method : ''
      const params = (m.params && typeof m.params === 'object' ? m.params : {}) as Record<string, unknown>
      Promise.resolve()
        .then(async (): Promise<unknown> => {
          if (method === 'address') {
            if (!import.meta.client) return null
            const widgetId = opts.widgetId()
            if (!(await ensureWalletAddressConsent(widgetId))) return null
            if (solWallet.address.value) return solWallet.address.value
            // Consent given but no wallet connected yet: a silent restore is
            // free; an explicit connect popup is coherent right after consent.
            const solana = await import('~/marketplace/solana')
            if (!solana.hasPhantom()) return null
            try {
              await solWallet.restore()
              if (solWallet.address.value) return solWallet.address.value
              return await solana.connectPhantom()
            } catch {
              return null
            }
          }
          if (method === 'proposeTransfer') {
            return await proposeWalletTransfer(params)
          }
          throw new Error(`ctx.wallet: unknown method '${method}'`)
        })
        .then((result) => post({ type: 'wallet:response', reqId, result }))
        .catch((err) => post({ type: 'wallet:response', reqId, error: String((err as Error)?.message ?? err) }))
    },
    'data:request'(m) {
      noteNetRequest(m.reqId, m.params, m.method)
      if (m.method === 'history') {
        const params = m.params as DataParams
        connectionsReady()
          .then(() => {
            const { provider, conn } = resolve(params, m)
            // Route history through the shared hub: coalesces concurrent identical
            // fetches and briefly TTL-caches, so N widgets on the same
            // (venue,symbol,interval) don't each hit the venue (SCALABILITY #33).
            return hubHistory(provider, params, conn)
          })
          .then((result) => {
            // Remember this response as publishable demo data. ONLY here: history()
            // is public market OHLCV for a symbol — the one data shape a publish may
            // carry (see the privacy boundary in ~/widgets/demoData). Account,
            // positions, query, search, feed etc. must never gain this line.
            recordDemoHistory(demoTreeKey(opts.files()), params, result)
            post({ type: 'data:response', reqId: m.reqId, result })
          })
          .catch((err) => {
            // Preview surfaces hand us the published demo snapshot: replay it in
            // place of "Connect <venue>" so a reader without the author's
            // connectors still sees the widget alive (static, but real candles).
            const demo = demoHistoryFor(opts.demoData?.(), params ?? {})
            if (demo) {
              post({ type: 'data:response', reqId: m.reqId, result: demo })
              return
            }
            // No demo — try the author's published data feed, then surface the
            // original error (Connect Required, etc.).
            handleDataError(m, err)
          })
      } else if (m.method === 'account' || m.method === 'positions') {
        const params = m.params as AccountSelector | undefined
        connectionsReady()
          .then((): Promise<unknown> => {
            if (m.method === 'account') {
              const { provider, conn } = resolveCapable(params, 'fetchAccount', m)
              return provider.fetchAccount!(conn)
            }
            const { provider, conn } = resolveCapable(params, 'fetchPositions', m)
            return provider.fetchPositions!(conn)
          })
          .then((result) => post({ type: 'data:response', reqId: m.reqId, result }))
          .catch((err) => handleDataError(m, err))
      } else if (m.method === 'order' || m.method === 'closePosition') {
        const params = m.params as (OrderParams & ClosePositionParams) | undefined
        connectionsReady()
          .then(async (): Promise<unknown> => {
            // Untrusted (LLM-authored) widget code reached a REAL broker action. Gate it
            // behind an explicit host-side confirmation (SCALABILITY_BACKLOG #6) before
            // any money moves; a decline surfaces as a normal error to the widget.
            if (m.method === 'order') {
              const { provider, conn } = resolveCapable(params, 'placeOrder', m)
              const p = params as OrderParams
              const proceed = await orderConfirm.requestOrderConfirm({
                kind: 'order',
                venue: provider.id,
                account: p?.account,
                symbol: String(p?.symbol ?? ''),
                side: (p?.units ?? 0) < 0 ? 'sell' : 'buy',
                units: p?.units != null ? Math.abs(p.units) : undefined,
                type: p?.type,
                price: p?.price
              })
              if (!proceed) throw new Error('Order cancelled: not confirmed by the user')
              return provider.placeOrder!(p, conn)
            }
            const { provider, conn } = resolveCapable(params, 'closePosition', m)
            const p = params as ClosePositionParams & { account?: string }
            const proceed = await orderConfirm.requestOrderConfirm({
              kind: 'closePosition',
              venue: provider.id,
              account: p?.account,
              symbol: String(p?.symbol ?? ''),
              side: p?.side
            })
            if (!proceed) throw new Error('Close cancelled: not confirmed by the user')
            return provider.closePosition!(params as ClosePositionParams, conn)
          })
          .then((result) => post({ type: 'data:response', reqId: m.reqId, result }))
          .catch((err) => handleDataError(m, err))
      } else if (m.method === 'query') {
        // Read-only SQL against a connected DATABASE venue (e.g. ClickHouse).
        const params = m.params as QueryParams
        connectionsReady()
          .then((): Promise<unknown> => {
            const { provider, conn } = resolveCapable(params, 'query', m)
            return provider.query!(params, conn)
          })
          .then((result) => post({ type: 'data:response', reqId: m.reqId, result }))
          .catch((err) => handleDataError(m, err))
      } else if (m.method === 'sheet') {
        // Read a range of a connected SPREADSHEET venue (e.g. Google Sheets) as
        // a { columns, rows } table — the same shape `query` returns, addressed
        // by file/tab/range because a spreadsheet has no query language.
        const params = m.params as SheetParams
        connectionsReady()
          .then((): Promise<unknown> => {
            const { provider, conn } = resolveCapable(params, 'fetchSheet', m)
            return provider.fetchSheet!(params, conn)
          })
          .then((result) => post({ type: 'data:response', reqId: m.reqId, result }))
          .catch((err) => handleDataError(m, err))
      } else if (m.method === 'sheetTabs') {
        // List a spreadsheet's tabs, so a widget can read one by name instead of
        // guessing 'Sheet1'. Same capability marker as `sheet`.
        const params = (m.params ?? {}) as SheetTabsParams
        connectionsReady()
          .then((): Promise<unknown> => {
            const { provider, conn } = resolveCapable(params, 'fetchSheet', m)
            if (!provider.listSheetTabs) throw new Error(`${provider.name} cannot list spreadsheet tabs`)
            return provider.listSheetTabs(params, conn)
          })
          .then((result) => post({ type: 'data:response', reqId: m.reqId, result }))
          .catch((err) => handleDataError(m, err))
      } else if (m.method === 'scrape') {
        // Scrape a web page through a connected SCRAPING venue (e.g. Firecrawl).
        // The venue's own service fetches the target page — the host only ever
        // calls the venue's fixed API with the user's key (see
        // server/api/connections/firecrawl.post.ts).
        const params = m.params as ScrapeParams
        connectionsReady()
          .then((): Promise<unknown> => {
            const { provider, conn } = resolveCapable(params, 'scrape', m)
            return provider.scrape!(params, conn)
          })
          .then((result) => post({ type: 'data:response', reqId: m.reqId, result }))
          .catch((err) => handleDataError(m, err))
      } else if (m.method === 'feed') {
        // Read a feed of posts/messages/videos from a connected SOCIAL venue
        // (e.g. Telegram, X, YouTube, Discord).
        const params = m.params as SocialFeedParams
        connectionsReady()
          .then((): Promise<unknown> => {
            const { provider, conn } = resolveCapable(params, 'fetchFeed', m)
            return provider.fetchFeed!(params, conn)
          })
          .then((result) => post({ type: 'data:response', reqId: m.reqId, result }))
          .catch((err) => handleDataError(m, err))
      } else if (m.method === 'optionsChain') {
        // List real listed option contracts (expirations/strikes) from a venue
        // exposing an options-reference API (e.g. Massive).
        const params = m.params as OptionsChainParams
        connectionsReady()
          .then((): Promise<unknown> => {
            const { provider, conn } = resolveCapable(params, 'fetchOptionsChain', m)
            return provider.fetchOptionsChain!(params, conn)
          })
          .then((result) => post({ type: 'data:response', reqId: m.reqId, result }))
          .catch((err) => handleDataError(m, err))
      } else if (m.method === 'economy') {
        // Macro-economic series (yields, inflation, labor…) from a venue exposing
        // an economy API (e.g. Massive).
        const params = m.params as EconomicParams
        connectionsReady()
          .then((): Promise<unknown> => {
            const { provider, conn } = resolveCapable(params, 'fetchEconomic', m)
            return provider.fetchEconomic!(params, conn)
          })
          .then((result) => post({ type: 'data:response', reqId: m.reqId, result }))
          .catch((err) => handleDataError(m, err))
      } else if (m.method === 'venueGet') {
        // Raw read-only GET on a venue's REST API (long-tail surfaces: news,
        // fundamentals, snapshots…). GET-only + path allow-list enforced by the
        // venue proxy server-side.
        const params = m.params as VenueRestParams
        connectionsReady()
          .then((): Promise<unknown> => {
            const { provider, conn } = resolveCapable(params, 'restGet', m)
            return provider.restGet!(params, conn)
          })
          .then((result) => post({ type: 'data:response', reqId: m.reqId, result }))
          .catch((err) => handleDataError(m, err))
      } else if (m.method === 'customApi') {
        // GET on a USER-CONFIGURED "custom API" connection (venue id 'custom_api')
        // — the bring-your-own-REST-API escape hatch. Structurally identical to
        // venueGet above; the difference is the upstream host is the connection's
        // own meta.baseUrl rather than one fixed in an adapter, so the server route
        // re-validates it as an SSRF boundary on every request (see
        // server/api/connections/custom-api.post.ts).
        const params = m.params as CustomApiParams
        connectionsReady()
          .then((): Promise<unknown> => {
            const { provider, conn } = resolveCapable(params, 'restCustomApi', m)
            return provider.restCustomApi!(params, conn)
          })
          .then((result) => post({ type: 'data:response', reqId: m.reqId, result }))
          .catch((err) => handleDataError(m, err))
      } else if (
        m.method === 'collections' || m.method === 'collection' || m.method === 'search' ||
        m.method === 'retrieve' || m.method === 'scroll' || m.method === 'count' ||
        m.method === 'upsert' || m.method === 'delete'
      ) {
        // Vector-database ops (e.g. Qdrant): search / browse / write the user's
        // collections. The whole surface is gated on the `vectorSearch` marker — a
        // vector venue implements the full set.
        const method = m.method
        const sel = m.params as AccountSelector | undefined
        connectionsReady()
          .then((): Promise<unknown> => {
            const { provider, conn } = resolveCapable(sel, 'vectorSearch', m)
            switch (method) {
              case 'collections':
                return provider.listCollections!(conn)
              case 'collection':
                return provider.getCollection!(m.params as { collection: string }, conn)
              case 'search':
                return provider.vectorSearch!(m.params as DbSearchParams, conn)
              case 'retrieve':
                return provider.vectorRetrieve!(m.params as DbRetrieveParams, conn)
              case 'scroll':
                return provider.vectorScroll!(m.params as DbScrollParams, conn)
              case 'count':
                return provider.vectorCount!(m.params as DbCountParams, conn)
              case 'upsert':
                return provider.vectorUpsert!(m.params as DbUpsertParams, conn)
              default:
                return provider.vectorDelete!(m.params as DbDeleteParams, conn)
            }
          })
          .then((result) => post({ type: 'data:response', reqId: m.reqId, result }))
          .catch((err) => handleDataError(m, err))
      } else if (m.method === 'http') {
        // A public, KEYLESS HTTP GET. The only ctx.data method that needs no connection at
        // all: it exists because the sandbox blocks the widget's own network entirely
        // (`connect-src 'none'`), so without it a widget could not read any public endpoint
        // the connector registry doesn't cover — which is a large share of what people ask
        // for, and used to fail silently.
        //
        // Every safety rule (https only, no private/loopback/metadata hosts, no credentials
        // forwarded, one revalidated redirect, size + time caps, cache + coalescing) is
        // enforced SERVER-side in server/utils/openHttp — never here, where model-authored
        // params could influence it.
        const params = m.params as HttpParams
        const httpOnce = (): Promise<unknown> => $fetch<unknown>('/api/connections/http', { method: 'POST', body: params })
        connectionsReady()
          .then(httpOnce)
          .catch((err: { statusCode?: number; status?: number }) => {
            // ONE spaced retry for the transient class only. Free open-data upstreams
            // COLD-START (Frankfurter measured ~13s cold vs the proxy's 10s cap — see
            // test/live/liveHelpers.ts), so the first hit times out as a proxy 504 and
            // a second, seconds later, lands on a warm worker instantly. Without this,
            // that class reached the widget as a dead data load. Gateway 502s and pure
            // network drops get the same one chance; every 4xx (blocked host, bad URL,
            // too large) is a deliberate refusal and stays terminal — retrying those
            // would just double-tax the proxy for the same answer.
            const status = Number(err?.statusCode ?? err?.status ?? Number.NaN)
            const transient = status === 502 || status === 504 || Number.isNaN(status)
            if (!transient) throw err
            return new Promise((resolve) => setTimeout(resolve, 1200)).then(httpOnce)
          })
          .then((result) => post({ type: 'data:response', reqId: m.reqId, result }))
          .catch((err) => post({
            type: 'data:response',
            reqId: m.reqId,
            // Surface the server's reason (blocked host, timeout, too large) rather than a
            // bare "failed", so the widget — and the agent reading its logs — can act on it.
            error: String(err?.data?.statusMessage ?? err?.statusMessage ?? err?.message ?? err)
          }))
      } else if (m.method === 'mapGeocode' || m.method === 'mapStreetViewAt') {
        // ctx.map.geocode()/reverseGeocode()/streetViewAt(). Unlike tiles and Street
        // View IMAGES — which are plain URLs the widget drops into an <img> — these
        // need an answer back, so they ride the same data:request channel as
        // ctx.data.http above. The platform's map key is attached server-side and
        // never reaches this composable, let alone the sandbox.
        const p = (m.params ?? {}) as { q?: string; lat?: number; lng?: number }
        const query = new URLSearchParams()
        if (m.method === 'mapGeocode' && typeof p.q === 'string') query.set('q', p.q)
        if (typeof p.lat === 'number') query.set('lat', String(p.lat))
        if (typeof p.lng === 'number') query.set('lng', String(p.lng))
        const path = m.method === 'mapGeocode' ? '/api/maps/geocode' : '/api/maps/streetview'
        if (m.method === 'mapStreetViewAt') query.set('meta', '1')
        $fetch<unknown>(`${path}?${query.toString()}`)
          .then((result) => post({
            type: 'data:response',
            reqId: m.reqId,
            // Unwrap the route's envelope so ctx.map.geocode() resolves the array of
            // places directly, rather than making every widget reach through a
            // `.results` the type never mentions. streetViewAt is already flat.
            result: m.method === 'mapGeocode' ? ((result as { results?: unknown })?.results ?? []) : result
          }))
          .catch((err) => post({
            type: 'data:response',
            reqId: m.reqId,
            // Same as ctx.data.http: surface the server's own reason ("Maps are not
            // configured on this deployment", "'lat' must be between -90 and 90") so
            // the widget — and the agent reading its logs — can act on it.
            error: String(err?.data?.statusMessage ?? err?.statusMessage ?? err?.message ?? err)
          }))
      } else {
        // Always answer the reqId — an unrecognized method would otherwise leave
        // the widget's request promise pending forever (silent hang).
        post({ type: 'data:response', reqId: m.reqId, error: `Unknown data method: ${m.method}` })
      }
    },
    'data:subscribe'(m) {
      const subId = m.subId as number
      connectionsReady().then(() => {
        const params = m.params as DataParams
        // No reqId: a subscription has no single response to succeed, so a resolved
        // subscribe records immediately. dataSignature normalizes it to `history` —
        // a published feed is polled at its ttl, never socketed.
        const { provider, conn } = resolve(params, { method: 'subscribe', params })
        // Register the subscription, then open it through the shared hub — the first
        // subscriber for a (venue,connection,symbol,interval) opens ONE upstream
        // WS/poll and every later widget joins the fan-out, so a dashboard of
        // duplicate charts opens one stream, not N (SCALABILITY #32). openSub is a
        // no-op while the widget's screen is off (dataPaused), so an off-screen
        // widget never opens a stream until it's shown.
        const entry: HostSub = {
          provider,
          params,
          conn,
          onCandle: (candle) => post({ type: 'data:tick', subId, candle }),
          // A terminal stream error (auth/quota) — surface it the same way an
          // unresolvable subscribe does so the widget stops waiting silently.
          onError: (message) => post({ type: 'data:tick', subId, error: message }),
          unsub: null
        }
        hostSubs.set(subId, entry)
        openSub(entry)
      }).catch((err) => {
        // Unresolvable subscription (e.g. provider not connected). subscribe() is
        // fire-and-forget with no reqId to reject, so surface the error as a
        // subId-keyed error tick — otherwise a subscribe-only widget silently
        // shows no data and no error (SCALABILITY_FINDINGS #34).
        post({ type: 'data:tick', subId, error: String((err as { message?: string })?.message ?? err) })
      })
    },
    'data:unsubscribe'(m) {
      const entry = hostSubs.get(m.subId as number)
      if (entry) {
        entry.unsub?.()
        hostSubs.delete(m.subId as number)
      }
    },
    'capture:result'(m) {
      const reqId = Number(m.reqId)
      settleCapture(reqId, (p) => {
        if (m.error) p.reject(new Error(String(m.error)))
        else
          p.resolve({
            dataUrl: String(m.dataUrl ?? ''),
            width: Number(m.width) || 0,
            height: Number(m.height) || 0
          })
      })
    },
    'eval:result'(m) {
      settleEval(Number(m.reqId), (p) => p.resolve({
        ok: m.ok !== false,
        value: String(m.value ?? ''),
        kind: EVAL_KINDS.has(String(m.kind) as WidgetEvalResult['kind'])
          ? (String(m.kind) as WidgetEvalResult['kind'])
          : 'object'
      }))
    },
    'perf:result'(m) {
      settlePerf(Number(m.reqId), (p) => {
        const s = (m.sample && typeof m.sample === 'object' ? m.sample : {}) as Record<string, unknown>
        const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)
        p.resolve({
          winMs: num(s.winMs),
          rafMs: num(s.rafMs),
          rafFrames: num(s.rafFrames),
          rafMaxMs: num(s.rafMaxMs),
          loopLagMs: num(s.loopLagMs),
          heapBytes: typeof s.heapBytes === 'number' && Number.isFinite(s.heapBytes) && s.heapBytes > 0 ? s.heapBytes : null,
          domNodes: num(s.domNodes),
          stateBytes: num(s.stateBytes),
          resCount: num(s.resCount),
          resMs: num(s.resMs),
          netReqs: netStats.reqs,
          netInBytes: netStats.inBytes,
          netOutBytes: netStats.outBytes,
          netLatMs: netStats.latN > 0 ? netStats.latMs / netStats.latN : null,
          paused: s.paused === true
        })
        // Reset with the sandbox half so both sides of the next probe cover the
        // same window.
        netStats.reqs = 0; netStats.inBytes = 0; netStats.outBytes = 0
        netStats.latMs = 0; netStats.latN = 0
      })
    },
  }

  function onMessage(e: MessageEvent) {
    if (e.source !== opts.iframe()?.contentWindow) return
    const m = parseBridgeMessage(e.data)
    if (!m) return
    // Note the ASK here rather than in each handler: the widget has declared it
    // draws from something the host has to fetch, which is what makes "still
    // waiting" distinguishable from "already showing everything it has".
    if (CONTENT_REQUESTS.has(m.type)) contentAsked = true
    handlers[m.type](m)
  }

  // Full teardown on widget unmount: drop subscriptions and deregister from the
  // hub. (A plain frame swap only clearSubs()s; the new 'ready' re-registers.)
  function dispose() {
    clearSubs()
    roomWanted = false
    // Latch BEFORE releasing: an in-flight consent or lineage lookup that
    // resumes after this must not acquire a channel nobody will release.
    roomDisposed = true
    leaveRoomChannel()
    appWanted.clear()
    appPresenceWanted.clear()
    appPublishWanted.clear()
    releaseAllAppChannels()
    // Persist any state still in the debounce window so a fast close/unmount
    // never drops the widget's last setState.
    flushPendingState()
    // Fail any capture still in flight so its caller's promise never dangles.
    for (const reqId of [...pendingCaptures.keys()]) {
      settleCapture(reqId, (p) => p.reject(new Error('Widget closed')))
    }
    // Same for a Terminal command still awaiting its reply.
    for (const reqId of [...pendingEvals.keys()]) {
      settleEval(reqId, (p) => p.reject(new Error('Terminal closed')))
    }
    // And for a metrics probe: the sampler's .catch() treats this as a skipped tick.
    for (const reqId of [...pendingPerf.keys()]) {
      settlePerf(reqId, (p) => p.reject(new Error('Widget closed')))
    }
    // Mirror of the 'ready' gate: a Terminal never registered, so it has no token and
    // this is a no-op for it — and dropping only OUR registration leaves any other
    // mounted view of the same widget routable.
    unregisterBus?.()
    unregisterBus = null
    opts.onEmbed(null)
  }

  return {
    onMessage,
    clearSubs,
    pauseData,
    resumeData,
    postTheme,
    capture,
    evaluate,
    perfProbe,
    postFilesChanged,
    dropFiles,
    dispose,
    /** Has this document asked the host for content it hasn't been given yet? Lets a
     *  host distinguish "a widget that draws from data and is still waiting" from
     *  "a clock, which is already showing everything it will ever show". */
    awaitingContent: () => contentAsked && !contentDelivered
  }
}
