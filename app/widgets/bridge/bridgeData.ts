// ctx.data — the host half of a widget's data/trading requests and live
// subscriptions. A request resolves to the right provider + the user's connection
// (the host holds the keys; the iframe only sees results), and subscriptions are
// streamed back in through the shared data hub. One per bridge (per running
// iframe); useWidgetBridge merges `handlers` into its dispatch map, and its post()
// choke point settles the call tracking kept here.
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
  OrderResult,
  QueryParams,
  EconomicParams,
  OptionsChainParams,
  ScrapeParams,
  SheetParams,
  CalendarListParams,
  ChatListParams,
  ChatMessagesParams,
  MailListParams,
  MailThreadParams,
  SheetTabsParams,
  SocialFeedParams,
  McpCallParams,
  McpToolsParams,
  VenueRestParams,
  VenueSendParams
} from '~/connections/contract'
import { PROVIDERS, defaultProviderFor, type ProviderConnection } from '~/connections'
import { assertCredentialsAvailable, assertWriteAccess, ConnectRequiredError } from '~/connections/credentials'
import { canonicalVenueId } from '~/connections/connectionTypes'
import { hubHistory, hubSubscribe } from '~/connections/dataHub'
import type { useConnections } from '~/composables/connections/useConnections'
import type { useWidgetConnections } from '~/composables/widgets/useWidgetConnections'
import { useWidgetDataCalls } from '~/composables/widgets/useWidgetDataCalls'
import { useWidgetDataFeed } from '~/composables/widgets/useWidgetDataFeed'
import type { useOrderConfirm } from '~/composables/widgets/useOrderConfirm'
import { announceTrade, hasAutoTrade } from '~/widgets/autoTrade'
import { demoHistoryFor, recordDemoHistory } from '~/widgets/demoData'
import { fetchHttpDirect, shouldTryDirect } from '~/widgets/bridge/httpDirect'
import { demoTreeKey } from '~/widgets/assets'
import type { createBridgeRpc } from '~/widgets/bridge/bridgeRpc'
import {
  connectCapabilityMessage,
  type BridgeContext,
  type BridgeHandlers,
  type BridgeMessageOf,
  type BrokerCapability
} from '~/widgets/bridge/helpers'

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

/** 'data:request' as the call-tracking helpers below read it. parseBridgeMessage()
 *  vouches for `type` only: `reqId` is checked (typeof number) wherever it keys
 *  anything, and `method` is either checked the same way or read on a branch that
 *  has already matched it to a string. */
type DataRequestCall = BridgeMessageOf<'data:request'> & { reqId: number; method: string }

export function createBridgeData(ctx: BridgeContext, deps: {
  connections: ReturnType<typeof useConnections>
  widgetConn: ReturnType<typeof useWidgetConnections>
  orderConfirm: ReturnType<typeof useOrderConfirm>
  rpc: Pick<ReturnType<typeof createBridgeRpc>, 'netPending' | 'noteNetRequest'>
  /** pauseData/resumeData take the live room and the app channels down and back up with the data. */
  room: { leaveRoomChannel: () => void; resumeRoom: () => void }
  apps: { releaseAllAppChannels: () => void; resumeAppChannels: () => void }
}) {
  const { opts, post, isRepl, shared } = ctx
  const { widgetConn, orderConfirm, room, apps } = deps
  const { netPending, noteNetRequest } = deps.rpc
  const { connections, ensureLoaded, runtimeConnFor, isVenueConnected } = deps.connections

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

  const dataCalls = useWidgetDataCalls()
  const pendingDataCalls = new Map<number, { method: string; params: unknown; venueId: string }>()
  /** Subscriptions whose first tick the mobile journal has already been told about. */
  const diagTicked = new Set<number>()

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
    throw new Error(connectCapabilityMessage(capability))
  }

  /** Show the user exactly what a widget wants to change on their account and wait for their
   *  yes. No "don't ask again": unlike an order, no two changes are alike. */
  async function confirmChange(venue: string, action: string, content: unknown, danger: boolean): Promise<void> {
    const proceed = await orderConfirm.requestOrderConfirm({
      kind: 'connectorWrite',
      venue,
      action,
      ...(content === undefined || content === null ? {} : { content: JSON.stringify(content, null, 2) }),
      danger,
      widgetTitle: opts.title?.()?.trim() || ''
    })
    if (!proceed) throw new Error('Change cancelled: not confirmed by the user')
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
    shared.roomPaused = true
    // Tell the sandbox to park requestAnimationFrame too: an off-screen game
    // loop drawing into an invisible canvas still runs on the HOST's main
    // thread. 'data:resume' below un-parks it.
    post({ type: 'data:pause' })
    room.leaveRoomChannel()
    // App channels leave too; appWanted remembers which to re-acquire.
    apps.releaseAllAppChannels()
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
    shared.roomPaused = false
    // Rejoin the live room the widget had subscribed to before the pause. The
    // widget re-reads the board in ctx.onResume (fired below); changes that
    // landed while away also arrive via the registry's resync.
    room.resumeRoom()
    // Same for the app channels the document held before the pause (and its
    // presence, re-evaluated). Nothing is replayed — the widget re-reads with
    // ctx.db.query in onResume.
    apps.resumeAppChannels()
    for (const entry of hostSubs.values()) openSub(entry)
    post({ type: 'data:resume' })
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

  const handlers: Pick<BridgeHandlers, 'data:request' | 'data:subscribe' | 'data:unsubscribe'> = {
    'data:request'(msg) {
      const m = msg as DataRequestCall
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
            // any money moves; a decline surfaces as a normal error to the widget. The one
            // way past the dialog is the owner's auto-trade consent for THIS widget — and
            // only in its real runtime: a thumbnail or a preview (stats off) always asks,
            // so a widget's own trading loop can never fire from a hidden render.
            const widgetId = opts.widgetId()
            const widgetTitle = opts.title?.()?.trim() || undefined
            const auto = opts.reportActivity?.() !== false && await hasAutoTrade(widgetId)
            const isOrder = m.method === 'order'
            const { provider, conn } = resolveCapable(params, isOrder ? 'placeOrder' : 'closePosition', m)
            const p = params as OrderParams & ClosePositionParams
            const side = isOrder ? ((p?.units ?? 0) < 0 ? 'sell' : 'buy') : p?.side
            const units = isOrder && p?.units != null ? Math.abs(p.units) : undefined
            if (!auto) {
              const proceed = await orderConfirm.requestOrderConfirm({
                kind: isOrder ? 'order' : 'closePosition',
                venue: provider.id,
                account: p?.account,
                symbol: String(p?.symbol ?? ''),
                side,
                ...(units != null ? { units } : {}),
                ...(isOrder ? { type: p?.type, price: p?.price } : {}),
                widgetId,
                ...(widgetTitle ? { widgetTitle } : {})
              })
              if (!proceed) throw new Error(isOrder ? 'Order cancelled: not confirmed by the user' : 'Close cancelled: not confirmed by the user')
            }
            const result = isOrder
              ? await provider.placeOrder!(p, conn)
              : await provider.closePosition!(params as ClosePositionParams, conn)
            const r = result as Partial<OrderResult> | undefined
            announceTrade({
              widgetId,
              widgetTitle,
              venue: provider.id,
              action: isOrder ? 'order' : 'close',
              symbol: r?.instrument || String(p?.symbol ?? ''),
              side,
              units: r?.units ?? units,
              status: r?.status,
              price: r?.price,
              reason: r?.reason,
              orderId: r?.orderId,
              auto,
              cloud: false
            })
            return result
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
      } else if (m.method === 'calendar' || m.method === 'calendarBusy') {
        // The user's calendar (Google Calendar). READ-ONLY for widgets: writes are
        // Copilot-only, behind its confirmation gate.
        const params = (m.params ?? {}) as CalendarListParams
        connectionsReady()
          .then((): Promise<unknown> => {
            const { provider, conn } = resolveCapable(params, 'calendarEvents', m)
            if (m.method === 'calendarBusy') {
              if (!provider.calendarBusy) throw new Error(`${provider.name} cannot list busy times`)
              return provider.calendarBusy(params, conn)
            }
            return provider.calendarEvents!(params, conn)
          })
          .then((result) => post({ type: 'data:response', reqId: m.reqId, result }))
          .catch((err) => handleDataError(m, err))
      } else if (m.method === 'mail' || m.method === 'mailThread') {
        // The user's mailbox (Gmail). READ-ONLY for widgets: replying is Copilot-only.
        const params = (m.params ?? {}) as MailListParams & MailThreadParams
        connectionsReady()
          .then((): Promise<unknown> => {
            const { provider, conn } = resolveCapable(params, 'mailThreads', m)
            if (m.method === 'mailThread') {
              if (!provider.mailThread) throw new Error(`${provider.name} cannot read threads`)
              return provider.mailThread(params, conn)
            }
            return provider.mailThreads!(params, conn)
          })
          .then((result) => post({ type: 'data:response', reqId: m.reqId, result }))
          .catch((err) => handleDataError(m, err))
      } else if (m.method === 'chats' || m.method === 'chatMessages') {
        // The user's WhatsApp chats. READ-ONLY for widgets: sending is Copilot-only.
        const params = (m.params ?? {}) as ChatListParams & ChatMessagesParams
        connectionsReady()
          .then((): Promise<unknown> => {
            const { provider, conn } = resolveCapable(params, 'fetchChats', m)
            if (m.method === 'chatMessages') {
              if (!provider.fetchChatMessages) throw new Error(`${provider.name} cannot read chat messages`)
              return provider.fetchChatMessages(params, conn)
            }
            return provider.fetchChats!(params, conn)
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
      } else if (m.method === 'venueSend') {
        // A CHANGE on the user's account at a venue (GitHub): refused on a read-only
        // connection, else shown to the user in full before it is sent.
        const params = m.params as VenueSendParams
        connectionsReady()
          .then(async (): Promise<unknown> => {
            const { provider, conn } = resolveCapable(params, 'restSend', m)
            assertWriteAccess(provider.name, conn)
            const query = Object.keys(params.params ?? {}).length ? `?${new URLSearchParams(params.params as Record<string, string>)}` : ''
            await confirmChange(provider.name, `${params.method} ${params.path}${query}`, params.body, String(params.method).toUpperCase() === 'DELETE')
            return provider.restSend!(params, conn)
          })
          .then((result) => post({ type: 'data:response', reqId: m.reqId, result }))
          .catch((err) => handleDataError(m, err))
      } else if (m.method === 'mcpTools') {
        const params = (m.params ?? {}) as McpToolsParams
        connectionsReady()
          .then((): Promise<unknown> => {
            const { provider, conn } = resolveCapable(params, 'mcpCall', m)
            return provider.mcpTools!(params, conn)
          })
          .then((result) => post({ type: 'data:response', reqId: m.reqId, result }))
          .catch((err) => handleDataError(m, err))
      } else if (m.method === 'mcpCall') {
        // One tool of the venue's own MCP server. Only a tool the server marks read-only
        // runs without asking — and then the server is told to allow reads only, so a wrong
        // mark cannot turn into an unconfirmed change.
        const params = m.params as McpCallParams
        connectionsReady()
          .then(async (): Promise<unknown> => {
            const { provider, conn } = resolveCapable(params, 'mcpCall', m)
            const tool = (await provider.mcpTools!({}, conn)).find((t) => t.name === params.tool)
            if (!tool) {
              throw new Error(`${provider.name} offers no tool "${params.tool}" to this connection. List them with ctx.data.mcpTools(); tools that change data need the connection's Access set to "Read and write".`)
            }
            if (!tool.readOnly) {
              assertWriteAccess(provider.name, conn)
              await confirmChange(provider.name, tool.name, params.args, tool.destructive)
            }
            return provider.mcpCall!(params, conn, { write: !tool.readOnly })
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
          // The proxy's IP was refused (403/429/451 from upstream): try the same read from
          // the user's browser before handing the refusal to the widget. See httpDirect.ts.
          .then(async (result) => (shouldTryDirect(params, result) ? (await fetchHttpDirect(params)) ?? result : result))
          .catch(async (err) => {
            // Still timing out after the spaced retry (some APIs drop Cloudflare's ranges
            // silently): the browser may still be served. Otherwise the original error.
            const status = Number(err?.statusCode ?? err?.status ?? Number.NaN)
            if (status === 504 && shouldTryDirect(params, { status: 403 })) {
              const direct = await fetchHttpDirect(params)
              if (direct) return direct
            }
            throw err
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
    }
  }

  return {
    handlers,
    pendingDataCalls,
    settleDataCall,
    hostSubs,
    diagTicked,
    clearSubs,
    pauseData,
    resumeData,
    isDataPaused: () => dataPaused
  }
}
