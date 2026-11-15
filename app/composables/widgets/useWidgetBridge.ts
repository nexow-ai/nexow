// Bridges postMessage between the host and a sandboxed widget iframe. Keeps
// WidgetRuntime thin: it owns the iframe element, theme, and code, and hands us
// accessor callbacks. We resolve data/trading requests to the right provider +
// the user's connection (the host holds the keys; the iframe only sees results)
// and stream subscriptions back in. Behaviour is identical to the old inline
// implementation in WidgetRuntime.vue — only the dispatch was tidied into a map.
//
// This file is the facade: the lifecycle, state/store/glance/usage/scores/api
// handlers and the post() choke point. The other surfaces are built per bridge by
// the factories in ~/widgets/bridge/ (data, apps, room + wallet, files + embed, and
// the host-initiated capture/eval/perf calls) and merged into one dispatch map.
import { useWidgetDataRuntime } from '~/composables/collab/useWidgetDataRuntime'
import { registerWidgetDataFlush } from '~/widgets/dataCollab/persistence'
import { mobileTokenOwner } from '~/widgets/dataCollab/mobile'
import { spectatorVerdict } from '~/widgets/bridge/spectatorGate'
import { parseBridgeMessage, type BridgeMessageType } from '~/widgets/bridgeMessages'
import { deleteWidgetDataItem, getWidgetDataItem, getWidgetRecord, getWidgetState, listWidgetData, putWidgetDataItem, setWidgetState, type WidgetDataItem } from '~/widgets/db'
import { useSupabaseClient } from '#imports'
import { mobileDiag } from '~/connections/mobileDiagnostics'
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
import { useWidgetBus } from '~/composables/links/useWidgetBus'
import { useOrderConfirm } from '~/composables/widgets/useOrderConfirm'
import { useAuth } from '~/composables/account/useAuth'
import type { WidgetUser } from '~/widgets/sandbox'
import type { Json } from '~/types/database.types'
import { linkWidgetFiles } from '~/widgets/moduleGraph'
import { roughByteSize } from '~/widgets/stats/size'
import { recordConnectorCall, recordConnectorTick } from '~/monitor/connectorStats'
import type { WidgetPerfProbe } from '~/widgets/stats/types'
import {
  cloneJson,
  CONTENT_REPLIES,
  CONTENT_REQUESTS,
  type BridgeContext,
  type BridgeHandlers,
  type BridgeMessageOf,
  type SiteOpenRequest,
  type WidgetBridgeOptions,
  type WidgetEvalResult
} from '~/widgets/bridge/helpers'
import { createBridgeRoomWallet } from '~/widgets/bridge/bridgeRoomWallet'
import { createBridgeApps } from '~/widgets/bridge/bridgeApps'
import { createBridgeRpc } from '~/widgets/bridge/bridgeRpc'
import { createBridgeData } from '~/widgets/bridge/bridgeData'
import { reportNetworkCall, reportStreamTick } from '~/widgets/stats/networkReport'
import { createBridgeFilesEmbed } from '~/widgets/bridge/bridgeFilesEmbed'

export type { SiteOpenRequest, WidgetEvalResult }

export function useWidgetBridge(opts: WidgetBridgeOptions): {
  onMessage(e: MessageEvent): void
  clearSubs(): void
  pauseData(): void
  flushPending(): Promise<void>
  resumeData(): void
  postTheme(): void
  capture(req: { pixelRatio: number; backgroundColor?: string }): Promise<{ dataUrl: string; width: number; height: number }>
  evaluate(source: string): Promise<WidgetEvalResult>
  actionRequest(action?: string, input?: unknown, signal?: AbortSignal): Promise<unknown>
  perfProbe(options?: { audit?: boolean }): Promise<WidgetPerfProbe>
  /** Has this document asked the host for content it hasn't been given yet? */
  awaitingContent(): boolean
  /** Tell the frame its files changed (ctx.files.onChange). */
  postFilesChanged(): void
  /** Files were dropped on this widget: add them to its files, then tell the frame. */
  dropFiles(list: File[]): Promise<void>
  dispose(): void
} {
  const isRepl = () => opts.mode?.() === 'repl'
  const connectionStore = useConnections()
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
  const mobileWrites = new Set<Promise<unknown>>()
  const mobileWriteFailures = new Map<string, unknown>()
  const mobileWriteVersions = new Map<string, number>()
  function trackMobileWrite<T>(key: string, work: () => Promise<T>): Promise<T> {
    const version = (mobileWriteVersions.get(key) ?? 0) + 1
    mobileWriteVersions.set(key, version)
    // Register before awaiting a resume gate: a sharing barrier must include
    // writes which have not yet reached the network.
    const promise = Promise.resolve().then(work)
    mobileWrites.add(promise)
    void promise.then(() => {
      if (mobileWriteVersions.get(key) === version) mobileWriteFailures.delete(key)
    }, error => {
      if (mobileWriteVersions.get(key) === version) mobileWriteFailures.set(key, error)
    }).finally(() => { mobileWrites.delete(promise) })
    return promise
  }

  function mobileToken(): string | null {
    return opts.mobileAuthToken?.() || null
  }
  let nativeAccountEpoch = 0
  const stopNativeAccountWatch = watch(() => mobileTokenOwner(mobileToken()) ?? mobileToken(), () => { ++nativeAccountEpoch }, { flush: 'sync' })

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

  function nativeWriteScope() {
    const original = mobileToken(), widget = opts.widgetId(), epoch = nativeAccountEpoch
    const owner = mobileTokenOwner(original) ?? original
    return () => {
      const token = mobileToken()
      if (!token || epoch !== nativeAccountEpoch || (mobileTokenOwner(token) ?? token) !== owner || opts.widgetId() !== widget || shared.roomDisposed) throw new Error('Mobile widget session expired')
      return { authorization: `Bearer ${token}` }
    }
  }

  function mobileStoreRequest(method: 'list' | 'get' | 'put' | 'delete', key?: string, value?: unknown): Promise<unknown> {
    const write = method === 'put' || method === 'delete'
    const headers = nativeWriteScope()
    const request = async () => {
      if (write) await opts.mobileWriteGate?.()
      const res = await $fetch<{ result: unknown }>(`/api/mobile/widgets/${encodeURIComponent(opts.widgetId())}/store`, {
        method: 'POST', headers: headers(), body: { method, key, value }
      })
      headers()
      return res.result
    }
    return write ? trackMobileWrite('store:' + key, request) : request()
  }

  function persistMobileState(state: Record<string, unknown>): Promise<void> {
    const headers = nativeWriteScope()
    return trackMobileWrite('state', async () => {
      await opts.mobileWriteGate?.()
      await $fetch<unknown>(`/api/mobile/widgets/${encodeURIComponent(opts.widgetId())}/state`, {
        method: 'PUT', headers: headers(), body: { state }
      })
      headers()
    })
  }

  const sharedData = useWidgetDataRuntime(opts.widgetId, opts.files, {
    session: () => opts.mobileDataSession?.() ?? null, token: mobileToken
  })

  async function readInitialWidgetState(): Promise<Record<string, unknown>> {
    // Finish the previous document's debounce using its original shared/private
    // destination before a new frame observes different revisions.
    await flushPendingState()?.catch(() => {})
    sharedData.beginFrame()
    if (sharedData.isBound()) { const state = await sharedData.state(); if (state) return state }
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

  // The latches ctx.room and the app channels share — they describe the bridge,
  // not any one channel. The parts below each read them through `ctx.shared`.
  const shared: BridgeContext['shared'] = {
    // The widget's screen is off (pauseData → resumeData): no room or app channel
    // may be (re)acquired until it is shown again.
    roomPaused: false,
    // Set for good by dispose(). Every room/wallet path awaits something (a
    // lineage read, an RPC, a consent modal) and can resume after the widget is
    // gone; without this flag such a continuation would acquire a channel nobody
    // will ever release — a live socket and a stale presence entry until reload.
    roomDisposed: false
  }
  const ctx: BridgeContext = { opts, post, isRepl, shared }

  // Each part captures its own composables in THIS setup context; their handlers
  // run later, from postMessage events, where composables can no longer be called.
  const room = createBridgeRoomWallet(ctx, { supabase, orderConfirm, currentWidgetUser })
  const apps = createBridgeApps(ctx, { auth, orderConfirm, supabase, widgetTitle: room.widgetTitle })
  const rpc = createBridgeRpc(ctx)
  const data = createBridgeData(ctx, { connections: connectionStore, widgetConn, orderConfirm, rpc, room, apps })
  const files = createBridgeFilesEmbed(ctx, { webAccess, siteQuota })
  const { pendingDataCalls, settleDataCall, hostSubs, diagTicked, clearSubs, resumeData } = data
  function pauseData(): void { flushPendingState(); sharedData.setPaused(true); data.pauseData() }
  const { netStats, netPending, capture, evaluate, perfProbe, actionRequest } = rpc
  const { postFilesChanged, dropFiles } = files

  // FIRST CONTENT (see the `onContent` option). Two booleans per document: the widget
  // asked the host for something to draw, and the host has answered at least once.
  let contentAsked = false
  let contentDelivered = false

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
  let lastStateSave: Promise<unknown> | undefined
  let pendingStateShared = false
  function flushState() {
    if (stateTimer) {
      clearTimeout(stateTimer)
      stateTimer = null
    }
    if (pendingState) {
      // Surface a failed persist (e.g. quota exceeded) instead of dropping the
      // widget's runtime state silently into an unhandled rejection.
      const stateToSave = pendingState
      const id = opts.widgetId()
      const save = pendingStateShared
        ? sharedData.writeState(stateToSave)
        : setWidgetState(id, stateToSave)
      lastStateSave = save
      save.catch((err) => {
        console.warn('[nexow] failed to persist widget state', err)
      })
      pendingState = null
    }
    return lastStateSave
  }

  function flushPendingState() {
    if (pendingStateShared || !mobileToken()) {
      return flushState()
    }
    if (stateTimer) {
      clearTimeout(stateTimer)
      stateTimer = null
    }
    const state = pendingState
    pendingState = null
    if (state) {
      lastStateSave = persistMobileState(state)
      lastStateSave.catch((err) => {
        console.warn('[nexow] failed to persist mobile widget state', err)
      })
    }
    return lastStateSave
  }
  const unregisterDataFlush = registerWidgetDataFlush(opts.widgetId(), async () => { await flushPendingState(); await sharedData.drain() })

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
        // The widget's Stats tab (server activity, category 'network'): batched, cloud mode only.
        if (opts.reportActivity?.() !== false) reportNetworkCall({
          widgetId: opts.widgetId(),
          venue: track?.venueId || pending?.venueId || 'unknown',
          method: track?.method || pending?.method || 'data',
          ok: msg.error === undefined,
          latMs,
          inBytes,
          outBytes: pending?.outBytes ?? 0,
          ...(msg.error !== undefined ? { error: String(msg.error) } : {})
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
        if (opts.reportActivity?.() !== false) reportStreamTick(opts.widgetId(), entry.provider.id, msg.error === undefined, tickBytes)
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

  // Push the current theme into the live iframe so a recolor re-skins the running
  // widget (via ctx.onThemeChange) WITHOUT a rebuild. A no-op before the iframe
  // exists; the 'ready' handshake's init already carries the latest theme.
  function postTheme() {
    post({ type: 'theme:update', theme: opts.theme() })
  }

  // Each handler receives the validated message; the dispatch below picks one by
  // m.type. parseBridgeMessage() narrows/validates inbound messages at the seam,
  // so the map is keyed by the known BridgeMessageType union (a new message type
  // is a compile-time gap here) and an unknown/foreign message never reaches a
  // handler. Each handler's `m` is the BridgeMessage member for its key; bodies
  // keep their per-field casts — the seam guard is the win.
  const handlers: BridgeHandlers = {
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
        // The sandbox sends `code` too (bridgeListeners.ts); the message type just doesn't declare it.
        code: String((m as typeof m & { code?: unknown }).code ?? ''),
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
      if (data.isDataPaused()) post({ type: 'data:pause' })
      // The fresh document's handler registries start empty, so its first
      // room handler will re-send room:subscribe — mirror that by leaving.
      room.leaveRoom()
      // Likewise the app channels (the fresh document's handler map is empty),
      // and the cached deployment target: a document rebuilt after a redeploy
      // must not keep calling the previous one.
      apps.resetAppDocument()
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
      pendingStateShared = sharedData.usesSharedFrame()
      if (stateTimer) clearTimeout(stateTimer)
      stateTimer = setTimeout(() => {
        stateTimer = null
        flushPendingState()
      }, 300)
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
          if (sharedData.usesSharedFrame()) return await sharedData.store(method, key, method === 'put' ? storeValueCopy(m.value) : undefined)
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
    ...files.handlers,
    ...room.handlers,
    ...apps.handlers,
    ...data.handlers,
    ...rpc.handlers
  }

  // Correlates the message with its handler: handlers[type] takes exactly the
  // message parseBridgeMessage() returned for that type.
  function dispatch<K extends BridgeMessageType>(type: K, m: BridgeMessageOf<K>): void {
    handlers[type](m)
  }

  function onMessage(e: MessageEvent) {
    if (e.source !== opts.iframe()?.contentWindow) return
    const m = parseBridgeMessage(e.data)
    if (!m) return
    // A spectator's sandbox runs someone else's code: nothing of the viewer's own.
    if (opts.spectator?.()) {
      const verdict = spectatorVerdict(m as unknown as { type: string, reqId?: unknown, method?: unknown })
      if (!verdict.allow) {
        if (verdict.reply) post(verdict.reply)
        return
      }
    }
    // Note the ASK here rather than in each handler: the widget has declared it
    // draws from something the host has to fetch, which is what makes "still
    // waiting" distinguishable from "already showing everything it has".
    if (CONTENT_REQUESTS.has(m.type)) contentAsked = true
    dispatch(m.type, m)
  }

  // Full teardown on widget unmount: drop subscriptions and deregister from the
  // hub. (A plain frame swap only clearSubs()s; the new 'ready' re-registers.)
  function dispose() {
    stopNativeAccountWatch()
    unregisterDataFlush()
    clearSubs()
    // Latch BEFORE releasing: an in-flight consent or lineage lookup that
    // resumes after this must not acquire a channel nobody will release.
    shared.roomDisposed = true
    room.leaveRoom()
    apps.dropAppChannels()
    // Persist any state still in the debounce window so a fast close/unmount
    // never drops the widget's last setState.
    sharedData.dispose(flushPendingState())
    // Fail any capture, Terminal command or metrics probe still awaiting the frame.
    rpc.failPending()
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
    resumeData: () => { sharedData.setPaused(false); resumeData() },
    async flushPending() {
      await flushPendingState()
      while (mobileWrites.size) await Promise.allSettled([...mobileWrites])
      await sharedData.drain()
      if (mobileWriteFailures.size) throw mobileWriteFailures.values().next().value
      const issue = sharedData.notices?.value[opts.widgetId()]
      if (issue && issue !== 'updates') throw new Error('Resolve the shared widget data notice before continuing')
    },
    postTheme,
    capture,
    evaluate,
    perfProbe,
    actionRequest,
    postFilesChanged,
    dropFiles,
    dispose,
    /** Has this document asked the host for content it hasn't been given yet? Lets a
     *  host distinguish "a widget that draws from data and is still waiting" from
     *  "a clock, which is already showing everything it will ever show". */
    awaitingContent: () => contentAsked && !contentDelivered
  }
}
