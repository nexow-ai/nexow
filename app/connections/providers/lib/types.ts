// The connector abstraction. Each broker / exchange / data provider implements
// `MarketProvider`, mapping its own API onto the common Candle / DataParams shape
// so widgets request data the same way from any venue — and can mix venues in one
// widget to cross-reference markets.
//
// Provider methods run HOST-SIDE (never inside the widget iframe). The host holds
// the keys. CORS-friendly venues call the API straight from the browser; the rest
// route through the Nitro proxy at /api/connections/* while the key still
// originates in the browser (see ./direct for the per-venue browser-direct flag).
//
// Candle history/subscribe is the BASELINE; every other data shape (account, trading,
// SQL query, vector search) is an OPTIONAL capability method returning its own
// normalized shape — presence of the method IS the capability. To add a new data
// shape (quotes, order book, options chain, …) follow docs/provider-capabilities.md
// rather than overloading Candle. Add such seams only when wiring a real adapter that
// needs them (SCALABILITY_BACKLOG #62), not speculatively.

import type {
  AccountSummary,
  Candle,
  CalendarBusy,
  CalendarEvent,
  CalendarListParams,
  CalendarWriteParams,
  ChatListParams,
  ChatMessage,
  ChatMessagesParams,
  ChatSummary,
  MailListParams,
  MailMessage,
  MailThread,
  MailThreadParams,
  ClosePositionParams,
  CollectionInfo,
  CustomApiParams,
  DataParams,
  DbCountParams,
  DbDeleteParams,
  DbRetrieveParams,
  DbScrollParams,
  DbScrollResult,
  DbSearchParams,
  DbSelector,
  DbUpsertParams,
  DbWriteResult,
  EconomicParams,
  EconomicRow,
  HttpResult,
  OptionContract,
  OptionsChainParams,
  OrderParams,
  OrderResult,
  Position,
  ProviderSpec,
  QueryParams,
  QueryResult,
  ScrapeParams,
  ScrapeResult,
  SheetParams,
  SheetTab,
  SheetTable,
  SheetTabsParams,
  SocialFeedParams,
  SocialPost,
  VectorPoint,
  McpCallParams,
  McpCallResult,
  McpToolInfo,
  McpToolsParams,
  VenueRestParams,
  VenueSendParams
} from '~/connections/contract'
import type { ConnectionAccount, ConnectionScope } from '~/connections/connectionTypes'
import type { GoogleFastService } from './googleConnect'

/** What a venue's `validate` resolves: the normalized environment plus every
 *  account the credential can reach (auto-discovered — never collapsed to one). */
export interface ValidateResult {
  environment?: 'practice' | 'live'
  accounts?: ConnectionAccount[]
}

/** What pairing with an installed wallet resolves: the consented public address
 *  plus any provider-specific meta (e.g. the wallet's current chain). */
export interface WalletPairing {
  address: string
  meta?: Record<string, string>
}

/** A stored connection: the user's key + provider-specific metadata. */
export interface ProviderConnection {
  providerId: string
  apiKey: string
  meta?: Record<string, string>
  /** Set when the connection is KNOWN to exist but its secrets could not be read
   *  on this device (cloud vault unreachable / encrypted under another deployment's
   *  NUXT_SECRETS_KEY, or a rotated local device key). The host refuses the call
   *  instead of sending empty credentials upstream — see ~/connections/credentials. */
  credentialsUnavailable?: boolean
}

/** A field the connect form should collect besides the API key. */
export interface ConnectField {
  key: string
  label: string
  type?: 'text' | 'select'
  placeholder?: string
  optional?: boolean
  options?: { label: string; value: string }[]
}

export interface MarketProvider {
  id: string
  name: string
  description: string
  /** Declarative, model-facing addressing spec (symbol format, intervals) used to
   *  build the codegen capability card. Omit for keyless/internal-only providers. */
  spec?: ProviderSpec
  /** Whether an API key is required before the provider can serve data. */
  requiresKey: boolean
  /** Extra fields (besides the API key) the connect form collects. */
  fields: ConnectField[]
  /** What a connection to this venue can do. First entry is the default scope. */
  scopes: ConnectionScope[]
  /** Demo/live environments this venue supports, if any. */
  environments?: { value: 'demo' | 'live'; label: string }[]
  /** Whether the venue supports holding multiple accounts. */
  multiAccount?: boolean
  /** Validate the key and discover what it can reach (environment + accounts).
   *  Throws with a human-readable message on invalid input. */
  validate?: (input: { apiKey: string; meta: Record<string, string> }) => Promise<ValidateResult>
  /** Pair with the user's INSTALLED wallet (browser extension, or the wallet
   *  app's in-app browser on mobile) to obtain the public address with the
   *  user's consent — the wallet's own approval popup, no typed-in address.
   *  Present only for WALLET venues; its presence drives the "Connect <wallet>"
   *  button in the connect form. Read-only by design: the request is for the
   *  address (and current chain), NEVER for signatures or transactions. Throws
   *  with guidance when no wallet is detected or the user declines. */
  pairWallet?: () => Promise<WalletPairing>
  /** Mint long-lived credentials through the venue's OAuth consent POPUP: build
   *  the authorize URL from the fields already typed into the connect form (e.g.
   *  the Client ID), collect the one-time code on /oauth/<venue>, and exchange
   *  it server-side via the venue's proxy route. Resolves with the credential
   *  fields to merge back into the form (e.g. { refreshToken }). Present only
   *  for OAuth venues; its presence drives the "Authorize with <venue>" button
   *  in the connect form (see lib/oauthPopup). Throws with guidance when
   *  prerequisites are missing or the user denies access. */
  authorizeOAuth?: (input: { credentials: Record<string, string> }) => Promise<Record<string, string>>
  fetchHistory: (params: DataParams, conn: ProviderConnection | null) => Promise<Candle[]>
  subscribe: (
    params: DataParams,
    conn: ProviderConnection | null,
    cb: (c: Candle) => void,
    /** Called with a terminal error (auth/quota) when a stream stops for good. */
    onError?: (message: string) => void
  ) => () => void
  /** Account summary (balance/NAV/margin/P&L). Present only for brokers that expose it. */
  fetchAccount?: (conn: ProviderConnection | null) => Promise<AccountSummary>
  /** Open positions. Present only for brokers that expose it. */
  fetchPositions?: (conn: ProviderConnection | null) => Promise<Position[]>
  /** Place a real order. Present only for brokers that support trading. */
  placeOrder?: (params: OrderParams, conn: ProviderConnection | null) => Promise<OrderResult>
  /** Close an open position. Present only for brokers that support trading. */
  closePosition?: (params: ClosePositionParams, conn: ProviderConnection | null) => Promise<OrderResult>
  /** Run a read-only SQL query. Present only for DATABASE venues (kind=db, e.g.
   *  ClickHouse) — these serve query results instead of candles, so a widget calls
   *  ctx.data.query() rather than history()/subscribe(). */
  query?: (params: QueryParams, conn: ProviderConnection | null) => Promise<QueryResult>
  /** Read a range of a spreadsheet as a {columns, rows} table. Present only for
   *  SPREADSHEET venues (kind=db, dbType=sheet, e.g. Google Sheets) — these have
   *  no query language, so a widget addresses them by file + tab + A1 range with
   *  ctx.data.sheet() rather than ctx.data.query(). Its presence IS the
   *  spreadsheet capability marker. */
  fetchSheet?: (params: SheetParams, conn: ProviderConnection | null) => Promise<SheetTable>
  /** List a spreadsheet's tabs, so a widget can read one by name. Rides along
   *  with `fetchSheet` on every spreadsheet venue. */
  listSheetTabs?: (params: SheetTabsParams, conn: ProviderConnection | null) => Promise<SheetTab[]>
  // --- Vector database surface (kind=db, dbType=vector, e.g. Qdrant). A vector
  // venue implements these instead of fetchHistory/subscribe and is surfaced to
  // widgets as ctx.data.search / retrieve / scroll / count / upsert / delete.
  // `vectorSearch` is the marker the host gates the whole surface on; a vector
  // venue implements the full set. ---
  /** List collections the connection can see. */
  listCollections?: (conn: ProviderConnection | null) => Promise<CollectionInfo[]>
  /** Describe one collection (size, dimensionality, metric). */
  getCollection?: (params: { collection: string } & DbSelector, conn: ProviderConnection | null) => Promise<CollectionInfo>
  /** Nearest-neighbour search; the presence marker for the vector capability. */
  vectorSearch?: (params: DbSearchParams, conn: ProviderConnection | null) => Promise<VectorPoint[]>
  /** Fetch points by id. */
  vectorRetrieve?: (params: DbRetrieveParams, conn: ProviderConnection | null) => Promise<VectorPoint[]>
  /** Page through a collection. */
  vectorScroll?: (params: DbScrollParams, conn: ProviderConnection | null) => Promise<DbScrollResult>
  /** Count points (optionally filtered). */
  vectorCount?: (params: DbCountParams, conn: ProviderConnection | null) => Promise<number>
  /** Insert or overwrite points. WRITES real data. */
  vectorUpsert?: (params: DbUpsertParams, conn: ProviderConnection | null) => Promise<DbWriteResult>
  /** Delete points by id or filter. DESTRUCTIVE. */
  vectorDelete?: (params: DbDeleteParams, conn: ProviderConnection | null) => Promise<DbWriteResult>
  /** Read a normalized feed of posts/messages/videos. Present only for SOCIAL
   *  venues (kind=social, e.g. Telegram/X/YouTube/Discord): these serve a feed
   *  instead of candles, so a widget reads them with ctx.data.feed() rather than
   *  history()/subscribe(). Its presence IS the social capability marker. */
  fetchFeed?: (params: SocialFeedParams, conn: ProviderConnection | null) => Promise<SocialPost[]>
  /** Sign in through the venue's SERVER-OWNED OAuth flow (a Fast Connector): the
   *  Nexow server holds the tokens, the browser only learns the outcome. Its
   *  presence drives the one-click "Connect with <provider>" button in the connect
   *  form. `google` runs the Google consent popup for the named service. */
  fastAuth?: { kind: 'google'; service: GoogleFastService } | { kind: 'qr' }
  /** List calendar events. Present only for CALENDAR venues (Google Calendar);
   *  its presence IS the calendar capability marker (ctx.data.calendar). */
  calendarEvents?: (params: CalendarListParams, conn: ProviderConnection | null) => Promise<CalendarEvent[]>
  /** Busy intervals in a window (free/busy), for scheduling. */
  calendarBusy?: (params: CalendarListParams, conn: ProviderConnection | null) => Promise<CalendarBusy[]>
  /** Create a calendar event. WRITES to the user's real calendar. */
  calendarCreate?: (params: CalendarWriteParams, conn: ProviderConnection | null) => Promise<CalendarEvent>
  /** Update a calendar event by id. WRITES to the user's real calendar. */
  calendarUpdate?: (params: CalendarWriteParams, conn: ProviderConnection | null) => Promise<CalendarEvent>
  /** Delete a calendar event by id. DESTRUCTIVE. */
  calendarDelete?: (params: CalendarWriteParams, conn: ProviderConnection | null) => Promise<void>
  /** List mail threads (inbox or search). Present only for MAIL venues (Gmail);
   *  its presence IS the mail capability marker (ctx.data.mail). */
  mailThreads?: (params: MailListParams, conn: ProviderConnection | null) => Promise<{ threads: MailThread[]; nextPageToken: string | null }>
  /** Read every message of one thread (plain text). */
  mailThread?: (params: MailThreadParams, conn: ProviderConnection | null) => Promise<MailMessage[]>
  /** Reply inside an existing thread, from the user's own account. SENDS real mail. */
  mailReply?: (params: MailThreadParams, conn: ProviderConnection | null) => Promise<{ to: string }>
  /** List chats (newest first). Present only for CHAT venues (WhatsApp); its presence IS the
   *  chat capability marker (ctx.data.chats). */
  fetchChats?: (params: ChatListParams, conn: ProviderConnection | null) => Promise<ChatSummary[]>
  /** Read the messages of one chat, oldest first. */
  fetchChatMessages?: (params: ChatMessagesParams, conn: ProviderConnection | null) => Promise<ChatMessage[]>
  /** Send a text message into an EXISTING chat from the user's own number. SENDS a real message. */
  sendChatMessage?: (params: ChatMessagesParams, conn: ProviderConnection | null) => Promise<{ id: string }>
  /** List real listed option contracts (expirations/strikes) for an underlying.
   *  Present only for venues exposing an options-reference API (e.g. Massive);
   *  its presence IS the options-chain capability marker. Coexists with candle
   *  `data` — each returned contract symbol is chartable via fetchHistory. */
  fetchOptionsChain?: (params: OptionsChainParams, conn: ProviderConnection | null) => Promise<OptionContract[]>
  /** Macro-economic series (yields, inflation, labor…) keyed by venue-defined
   *  dataset ids. Present only for venues exposing an economy API (e.g. Massive);
   *  its presence IS the economic-series capability marker. */
  fetchEconomic?: (params: EconomicParams, conn: ProviderConnection | null) => Promise<EconomicRow[]>
  /** Raw read-only GET on the venue's REST API, for read surfaces that have no
   *  typed capability yet (news, fundamentals, snapshots…). The venue proxy
   *  enforces GET-only + a path allow-list; returns the venue's raw JSON. Its
   *  presence IS the venue-REST capability marker. */
  restGet?: (params: VenueRestParams, conn: ProviderConnection | null) => Promise<unknown>
  /** A change on the venue's REST API (ctx.data.venueSend). Refuses a connection whose
   *  owner left it read-only; CONFIRMING the change is the caller's job (the bridge). */
  restSend?: (params: VenueSendParams, conn: ProviderConnection | null) => Promise<unknown>
  /** The venue's own MCP server: its tools, and one call. `write` must be true for a tool
   *  that is not read-only; without it the server itself is asked to allow reads only. */
  mcpTools?: (params: McpToolsParams, conn: ProviderConnection | null) => Promise<McpToolInfo[]>
  mcpCall?: (params: McpCallParams, conn: ProviderConnection | null, opts?: { write?: boolean }) => Promise<McpCallResult>
  /** Scrape a web page through this venue's own service (e.g. Firecrawl) — the
   *  venue fetches `params.url` itself, we only ever call the venue's fixed API
   *  host. Present only for SCRAPING venues (kind=service); its presence IS the
   *  scrape capability marker, surfaced to widgets as ctx.data.scrape(). */
  scrape?: (params: ScrapeParams, conn: ProviderConnection | null) => Promise<ScrapeResult>
  /** GET a path against a USER-CONFIGURED base URL (the custom_api venue only) —
   *  unlike every other method here, the upstream host is not fixed in code, it's
   *  the connection's own `meta.baseUrl`. Present only on the custom_api adapter;
   *  its presence IS the capability marker. Returns {status,data,text} rather than
   *  raw JSON, since an arbitrary user endpoint isn't guaranteed to return
   *  well-behaved JSON. */
  restCustomApi?: (params: CustomApiParams, conn: ProviderConnection | null) => Promise<HttpResult>
}
