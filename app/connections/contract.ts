// The broker / market-data contract — the normalized data shapes every venue
// adapter produces and the host hands to widgets via ctx.data. DOM-free and a
// dependency-free leaf, so adapters, the widget runtime, and the Nitro route can
// all import it without cycles. (Split out of the old app/utils/widgetContract.ts.)

/** A single OHLCV candle. Times are unix seconds (UTC). */
export interface Candle {
  time: number
  open: number
  high: number
  low: number
  close: number
  volume?: number
}

/** A normalized open trade — the unit an account snapshot is made of (what the
 *  new-trade processor diffs on, what `ctx.connections.account` returns). */
export interface OpenTrade {
  id: string
  instrument: string
  /** Signed units (positive long, negative short). */
  units: number
  price: number
  openTime: string
  unrealizedPL: number
}

/** Parameters for a market-data request. */
export interface DataParams {
  symbol: string
  /** e.g. '1m' '5m' '1h' '4h' '1d' */
  interval?: string
  /** max number of candles for history() */
  limit?: number
  /** Which connected provider (venue id) to pull from. Omit to let the host pick
   *  by symbol shape; prefer setting it explicitly. Mixing providers in one widget
   *  is allowed so widgets can cross-reference data across markets. */
  provider?: string
  /** Target a specific saved connection/account on the venue. Omit to use the
   *  venue's default connection. `connectionId` is exact; `account` matches the
   *  account id or the connection label. */
  connectionId?: string
  account?: string
}

/** Normalized account summary for a connected broker. */
export interface AccountSummary {
  provider: string
  accountId: string
  currency: string
  /** Cash balance. */
  balance: number
  /** Net asset value (balance + unrealized P/L). */
  nav: number
  unrealizedPL: number
  realizedPL: number
  marginUsed: number
  marginAvailable: number
  openPositionCount: number
  openTradeCount: number
}

/** A normalized open position on a connected broker. */
export interface Position {
  provider: string
  symbol: string
  /** Net units; positive = long, negative = short. */
  units: number
  side: 'long' | 'short' | 'flat'
  averagePrice: number
  unrealizedPL: number
  realizedPL: number
  marginUsed: number
}

/** Parameters for placing an order on a connected broker. */
export interface OrderParams {
  provider?: string
  /** Target a specific saved account; omit to use the venue's default. */
  connectionId?: string
  account?: string
  symbol: string
  /** Signed quantity: positive = buy / long, negative = sell / short. */
  units: number
  /** 'market' (default) or 'limit'. */
  type?: 'market' | 'limit'
  /** Required for limit orders. */
  price?: number
  /** Time-in-force override (e.g. 'FOK', 'IOC', 'GTC'). Sensible default per type. */
  tif?: string
  /** Optional protective exits, as absolute prices. */
  takeProfit?: number
  stopLoss?: number
}

/** Parameters for closing an open position. */
export interface ClosePositionParams {
  provider?: string
  /** Target a specific saved account; omit to use the venue's default. */
  connectionId?: string
  account?: string
  symbol: string
  /** Which side to close; omit to close the whole position. */
  side?: 'long' | 'short'
}

/** Normalized result of an order / close request. */
export interface OrderResult {
  provider: string
  status: 'filled' | 'pending' | 'cancelled' | 'rejected' | 'unknown'
  orderId?: string
  tradeId?: string
  instrument: string
  units: number
  price?: number
  reason?: string
}

/** Parameters for a SQL query against a connected database venue (kind=db). The
 *  query runs HOST-SIDE against the user's database; the widget only ever sees the
 *  rows. Read-only — the proxy rejects anything that mutates data or schema. */
export interface QueryParams {
  /** The SQL to run. SELECT / WITH / SHOW / DESCRIBE / EXPLAIN only. */
  sql: string
  /** Which connected database venue to target (e.g. 'clickhouse'). */
  provider?: string
  /** Override the connection's default database/schema for this query. */
  database?: string
  /** Cap on returned rows; the host clamps to a safe maximum. */
  limit?: number
  /** Target a specific saved connection on the venue; omit to use the default. */
  connectionId?: string
  account?: string
}

/** Normalized result of a database query: column names in select order plus the
 *  rows as plain objects keyed by column name. JSON-safe so it crosses the
 *  postMessage bridge into the widget unchanged. */
export interface QueryResult {
  /** Column names in result order. */
  columns: string[]
  /** Result rows, each an object keyed by column name. */
  rows: Record<string, unknown>[]
  /** Number of rows returned (== rows.length). */
  rowCount: number
}

// ---------------------------------------------------------------------------
// Spreadsheet shapes (kind=db, dbType=sheet, e.g. Google Sheets). A spreadsheet
// venue is the third tabular surface next to SQL and vectors: the user's OWN
// rows, addressed by file + tab + A1 range instead of by a query. It gets its own
// call rather than reusing `query` because a spreadsheet has no query language —
// forcing SQL onto it would mean inventing one — but it returns the SAME
// {columns, rows} table, so anything that renders a query result renders a sheet.
// Like every other call these run HOST-SIDE (the credential never enters the
// iframe) and are surfaced to widgets as ctx.data.sheet / ctx.data.sheetTabs.
// ---------------------------------------------------------------------------

/** A read of one range from a connected spreadsheet venue. */
export interface SheetParams {
  /** Venue id (e.g. 'google_sheets'). Omit to use the only spreadsheet venue. */
  provider?: string
  connectionId?: string
  account?: string
  /** Spreadsheet id, or its full URL. Omit to use the connection's default
   *  spreadsheet, when one was configured at connect time. */
  spreadsheet?: string
  /** Tab name, exactly as it appears in the spreadsheet. Omit with no `range` to
   *  read the first tab. */
  sheet?: string
  /** A1 range, qualified ('Sheet1!A1:D100') or not ('A1:D100'). Omit to read the
   *  whole tab (capped by `limit`). */
  range?: string
  /** Treat the first row as column names (default true). False names the columns
   *  by spreadsheet letter — A, B, C… */
  header?: boolean
  /** Max data rows to return; the host clamps to a safe maximum. */
  limit?: number
}

/** A range read back as a table. `columns`/`rows`/`rowCount` are exactly the
 *  `QueryResult` shape, so one renderer serves both. */
export interface SheetTable {
  /** Column names — the header row, or spreadsheet letters when `header: false`.
   *  Blank headers fall back to the letter and duplicates get a `_2` suffix. */
  columns: string[]
  /** Data rows keyed by column name. Empty cells are null; numbers and booleans
   *  keep their JSON type (dates come back as the spreadsheet's own string). */
  rows: Record<string, unknown>[]
  rowCount: number
  /** The spreadsheet actually read. */
  spreadsheetId: string
  /** The spreadsheet's file name, when the call already had to read metadata. */
  title?: string
  /** The tab actually read — resolved by the host when the request named none. */
  sheet?: string
  /** The fully-qualified A1 range the venue returned. */
  range?: string
}

/** A calendar event, normalized across calendar venues (Google Calendar). */
export interface CalendarEvent {
  id: string
  title: string
  description?: string
  location?: string
  /** ISO datetime (timed) or YYYY-MM-DD (all day). */
  start: string
  /** ISO datetime, or YYYY-MM-DD EXCLUSIVE for all-day events. */
  end: string
  allDay: boolean
  url?: string
}

/** Which events to list: an explicit ISO window, or the next `days` (default 7). */
export interface CalendarListParams {
  provider?: string
  connectionId?: string
  account?: string
  from?: string
  to?: string
  days?: number
  limit?: number
}

/** An event to create/update. All-day: start/end are YYYY-MM-DD (end exclusive).
 *  Timed: ISO datetimes WITH a UTC offset. */
export interface CalendarEventInput {
  title: string
  description?: string
  location?: string
  allDay: boolean
  start: string
  end: string
}

export interface CalendarWriteParams {
  provider?: string
  connectionId?: string
  account?: string
  /** Event id — required for update/delete. */
  id?: string
  event?: CalendarEventInput
}

/** A busy interval. */
export interface CalendarBusy {
  start: string
  end: string
  allDay: boolean
}

/** A mail thread summary (Gmail). */
export interface MailThread {
  id: string
  subject: string
  /** Display name (or address) of the other party. */
  counterpart: string
  counterpartEmail: string
  snippet: string
  /** ISO datetime of the newest message. */
  date: string
  messageCount: number
  unread: boolean
  lastDirection: 'inbound' | 'outbound'
}

/** One message of a thread (plain text; attachments listed by name only). */
export interface MailMessage {
  id: string
  threadId: string
  direction: 'inbound' | 'outbound'
  fromName: string
  fromEmail: string
  to: string[]
  cc: string[]
  subject: string
  text: string
  date: string
  read: boolean
  attachments: { filename: string; contentType: string; size: number }[]
}

/** Which threads to list: the inbox, or a Gmail search (`q`, Gmail search syntax). */
export interface MailListParams {
  provider?: string
  connectionId?: string
  account?: string
  q?: string
  limit?: number
  pageToken?: string
}

export interface MailThreadParams {
  provider?: string
  connectionId?: string
  account?: string
  /** Thread id from a MailThread. */
  id?: string
  /** Reply text (mailReply only). */
  text?: string
  cc?: string[]
}

/** A chat of a connected messaging venue (WhatsApp). */
export interface ChatSummary {
  /** Chat key: a phone number (people) or a group id, no '+'. */
  id: string
  name: string
  isGroup: boolean
  /** ISO datetime of the newest message, when any. */
  lastMessageAt: string | null
  lastPreview: string
}

/** One message of a chat. */
export interface ChatMessage {
  id: string
  chatId: string
  fromMe: boolean
  /** Group sender's number (empty in direct chats and for own messages). */
  author: string
  authorName: string
  type: string
  text: string
  status: string | null
  /** ISO datetime. */
  sentAt: string
}

export interface ChatListParams {
  provider?: string
  connectionId?: string
  account?: string
  /** Filter by name or number. */
  q?: string
  limit?: number
}

export interface ChatMessagesParams {
  provider?: string
  connectionId?: string
  account?: string
  /** Chat id from a ChatSummary. */
  chat?: string
  limit?: number
  /** ISO datetime: only messages BEFORE it (paging back). */
  before?: string
  /** Message text (send only). */
  text?: string
}

/** Which spreadsheet a tab listing targets. */
export interface SheetTabsParams {
  provider?: string
  connectionId?: string
  account?: string
  /** Spreadsheet id or URL; omit to use the connection's default. */
  spreadsheet?: string
}

/** One tab (sheet) inside a spreadsheet. */
export interface SheetTab {
  /** Tab name — what `SheetParams.sheet` takes. */
  title: string
  /** Google's numeric tab id (the `gid` in a spreadsheet URL). */
  sheetId: number
  /** Position in the tab bar, 0-based. */
  index: number
  /** Grid size as the spreadsheet declares it — the allocated grid, not
   *  necessarily how many rows hold data. */
  rowCount?: number
  columnCount?: number
  /** Hidden tabs are listed (they still read) but flagged. */
  hidden?: boolean
}

// ---------------------------------------------------------------------------
// Vector-database shapes (kind=db, dbType=vector, e.g. Qdrant). A vector venue is
// the counterpart to the SQL `query` surface above: instead of {columns,rows} it
// answers nearest-neighbour search and point reads/writes over the user's OWN
// collections of embeddings + payloads. Like every other call, these run
// HOST-SIDE (the credential never enters the iframe) and are surfaced to widgets
// as ctx.data.search / retrieve / scroll / count / upsert / delete.
// ---------------------------------------------------------------------------

/** Which vector venue / connection / sub-account a request targets, mirroring how
 *  DataParams addresses a market connection. All optional — omit `provider` to use
 *  the only connected vector venue, omit the rest to use its default connection. */
export interface DbSelector {
  /** Venue id (e.g. 'qdrant'). */
  provider?: string
  connectionId?: string
  account?: string
}

/** One point (row) in a vector collection. */
export interface VectorPoint {
  id: string | number
  /** Similarity score — present on search results, absent on plain reads. */
  score?: number
  /** Arbitrary metadata stored alongside the vector. */
  payload?: Record<string, unknown> | null
  /** The stored vector(s), only when the request asks (withVector). An object
   *  keyed by name for collections with multiple named vectors. */
  vector?: number[] | Record<string, number[]> | null
}

/** Summary of one collection in a vector store. */
export interface CollectionInfo {
  name: string
  /** Number of points, when the venue reports it. */
  pointsCount?: number
  /** Vector dimensionality, for a single (unnamed) vector config. */
  dimension?: number
  /** Similarity metric, e.g. 'Cosine' | 'Euclid' | 'Dot'. */
  distance?: string
  /** Venue-reported health, e.g. 'green' | 'yellow' | 'red'. */
  status?: string
}

/** A nearest-neighbour search over a collection. */
export interface DbSearchParams extends DbSelector {
  collection: string
  /** Query vector. Mutually exclusive with `id` (search-by-example). */
  vector?: number[]
  /** Search by an existing point's vector instead of a raw `vector`. */
  id?: string | number
  /** Named vector to query, for multi-vector collections. */
  using?: string
  /** Max results (default 10). */
  limit?: number
  /** Venue-native metadata filter, passed through verbatim. */
  filter?: Record<string, unknown>
  /** Drop results scoring below this threshold. */
  scoreThreshold?: number
  /** Include stored payload (default true). */
  withPayload?: boolean
  /** Include stored vectors (default false). */
  withVector?: boolean
}

/** Fetch specific points by id. */
export interface DbRetrieveParams extends DbSelector {
  collection: string
  ids: (string | number)[]
  withPayload?: boolean
  withVector?: boolean
}

/** Page through a collection (optionally filtered), no query vector. */
export interface DbScrollParams extends DbSelector {
  collection: string
  /** Page size (default 50). */
  limit?: number
  /** Opaque cursor from a prior page's `nextOffset`; omit for the first page. */
  offset?: string | number | null
  filter?: Record<string, unknown>
  withPayload?: boolean
  withVector?: boolean
}

export interface DbScrollResult {
  points: VectorPoint[]
  /** Pass as the next call's `offset` to continue; null when exhausted. */
  nextOffset: string | number | null
}

export interface DbCountParams extends DbSelector {
  collection: string
  filter?: Record<string, unknown>
}

/** A point to write. `vector` is a flat array, or an object for named vectors. */
export interface DbPoint {
  id: string | number
  vector: number[] | Record<string, number[]>
  payload?: Record<string, unknown>
}

export interface DbUpsertParams extends DbSelector {
  collection: string
  points: DbPoint[]
  /** Block until the write is applied before resolving (default true). */
  wait?: boolean
}

export interface DbDeleteParams extends DbSelector {
  collection: string
  /** Delete by id list, or by `filter` — at least one must be set. */
  ids?: (string | number)[]
  filter?: Record<string, unknown>
  wait?: boolean
}

export interface DbWriteResult {
  /** Venue-reported status, e.g. 'acknowledged' | 'completed'. */
  status: string
  /** Monotonic operation id, when the venue returns one. */
  operationId?: number
}

// ---------------------------------------------------------------------------
// Social shapes (kind=social, e.g. Telegram / X / YouTube / Discord). A social
// venue is the counterpart to the market/db surfaces: instead of candles or SQL
// rows it answers a FEED of normalized posts/messages/videos. Like every other
// call these run HOST-SIDE (the token never enters the iframe) and are surfaced
// to widgets as ctx.data.feed(). One shape across every platform so a widget can
// read any social feed — or mix them — the same way.
// ---------------------------------------------------------------------------

/** Engagement counts on a social post, when the platform exposes them. Every
 *  field is optional — platforms surface different subsets. */
export interface SocialMetrics {
  likes?: number
  replies?: number
  reposts?: number
  views?: number
}

/** One normalized item from a social feed: a Telegram message, an X post, a
 *  YouTube video, a Discord message. Times are unix seconds (UTC). */
export interface SocialPost {
  /** Platform-native id of the post / message / video. */
  id: string
  /** Which venue produced it (e.g. 'telegram'). */
  provider: string
  /** Author display name, when known. */
  author?: string
  /** Author handle / username (e.g. 'nexow'), without a leading '@'. */
  handle?: string
  /** The channel / chat / feed this came from (id, username, or title). */
  channel?: string
  /** Post text / message body / video title (+ description). Never null. */
  text: string
  /** Creation time, unix seconds UTC. 0 when the platform omits it. */
  createdAt: number
  /** Canonical URL to the post / message / video, when resolvable. */
  url?: string
  /** Engagement counts, when the platform exposes them. */
  metrics?: SocialMetrics
  /** Venue-specific NUMERIC facts about the item, when the platform provides
   *  them — the machine-readable twin of what `text` narrates, so widgets can
   *  filter/sort without parsing strings (e.g. Strava: distance meters,
   *  movingTime seconds, elevationGain meters). */
  stats?: Record<string, number>
  /** Media attachment URLs (images, video thumbnails), when present. */
  media?: string[]
}

/** Which social venue / connection / sub-account a feed request targets, mirroring
 *  how DataParams addresses a market connection. */
export interface SocialFeedParams {
  /** Venue id (e.g. 'telegram'). Omit to use the only connected social venue. */
  provider?: string
  connectionId?: string
  account?: string
  /** Channel / chat / handle / channel-id to read from (platform-specific — a
   *  Telegram @channel, an X username, a YouTube channel id, a Discord channel id). */
  channel?: string
  /** Keyword search instead of a channel feed. Only venues whose card lists
   *  `social search` (e.g. X, YouTube) honour it. */
  query?: string
  /** Max items to return; the adapter clamps to a safe maximum. */
  limit?: number
}

/** One listed option contract from a venue's options-reference chain. */
export interface OptionContract {
  /** The venue's symbol for the CONTRACT itself — chartable via history()/subscribe()
   *  on the same venue (e.g. Massive's `O:AAPL250620C00190000`). */
  symbol: string
  /** Underlying ticker, e.g. 'AAPL'. */
  underlying: string
  type: 'call' | 'put'
  strike: number
  /** Expiration date, `YYYY-MM-DD`. */
  expiration: string
  /** Contract multiplier (typically 100 for US equity options). */
  sharesPerContract?: number
  /** 'american' | 'european' | 'bermudan' where the venue reports it. */
  exerciseStyle?: string
}

/** Which venue/connection an options-chain listing targets, plus its filters.
 *  Omitting every expiration filter means "currently listed (non-expired)"
 *  contracts — the venue adapter enforces that default. */
export interface OptionsChainParams {
  /** Venue id (e.g. 'massive'). Omit to use the only options-capable connection. */
  provider?: string
  connectionId?: string
  account?: string
  /** Underlying ticker, e.g. 'AAPL'. */
  underlying: string
  /** Exact expiration date filter, `YYYY-MM-DD`. */
  expiration?: string
  /** Only expirations on/after this date, `YYYY-MM-DD`. */
  expirationGte?: string
  /** Only expirations on/before this date, `YYYY-MM-DD`. */
  expirationLte?: string
  type?: 'call' | 'put'
  strikeGte?: number
  strikeLte?: number
  /** Max contracts to return; the adapter clamps to the venue maximum. */
  limit?: number
}

/** Which venue/connection a macro-economic series request targets. `dataset` ids
 *  are venue-defined (the venue's capability card / brief lists the valid ones —
 *  e.g. Massive's 'treasury_yields' | 'inflation' | 'inflation_expectations' |
 *  'labor_market'); the adapter rejects unknown ids with the valid list. */
export interface EconomicParams {
  provider?: string
  connectionId?: string
  account?: string
  dataset: string
  /** Only observations on/after this date, `YYYY-MM-DD`. */
  dateGte?: string
  /** Only observations on/before this date, `YYYY-MM-DD`. */
  dateLte?: string
  /** Max rows; the adapter clamps to the venue maximum. */
  limit?: number
  /** Date order; defaults to ascending (chart-friendly). */
  sort?: 'asc' | 'desc'
}

/** One dated observation of a macro-economic series. */
export interface EconomicRow {
  /** Observation date, `YYYY-MM-DD`. */
  date: string
  /** Numeric indicator fields as reported by the venue (e.g. `yield_10_year`,
   *  `cpi`, `unemployment_rate`). Non-numeric/null fields are dropped. */
  values: Record<string, number>
}

/**
 * A scrape request against a connected SCRAPING venue (kind=service, e.g.
 * Firecrawl). Unlike ctx.data.http() — which sends no credentials and is for a
 * public, KEYLESS endpoint — this reaches an arbitrary page THROUGH the venue's
 * own service, which does the actual fetch of `url` (rendering JS, following
 * redirects, running an anti-bot browser…) and hands back already-scraped
 * content. Present only on venues whose adapter implements `scrape`; that
 * presence is the capability marker, same as `query`/`vectorSearch`.
 */
export interface ScrapeParams {
  /** The page to scrape. Must be a full https:// URL. */
  url: string
  /** Which connected scraping venue to use (e.g. 'firecrawl'). Omit to use the
   *  only connected scraping-capable venue. */
  provider?: string
  /** Output formats to return. Defaults to ['markdown'] when omitted — that
   *  covers the common case (read the page's text) without pulling raw HTML a
   *  widget almost never needs. */
  formats?: ('markdown' | 'html' | 'links')[]
  /** Strip navigation/ads/boilerplate and return only the page's main content.
   *  Defaults to true — noisy chrome is rarely what a widget wants to render. */
  onlyMainContent?: boolean
  connectionId?: string
  account?: string
}

/** Normalized result of a scrape request. Only the fields matching the
 *  requested `formats` are populated. */
export interface ScrapeResult {
  provider: string
  /** The final URL scraped, after any redirect. */
  url: string
  title?: string
  description?: string
  /** Present when 'markdown' was requested (the default). */
  markdown?: string
  /** Present only when 'html' was explicitly requested. */
  html?: string
  /** Present only when 'links' was explicitly requested — every link found on
   *  the page, absolute-resolved. */
  links?: string[]
}

/**
 * A raw read-only GET against a connected venue's REST API — the long-tail escape
 * hatch for venue features that have no typed ctx.data call (news, fundamentals,
 * snapshots, reference listings…). The host attaches the connection's key and the
 * venue proxy enforces GET-only + a read-only path allow-list, so generated code
 * can reach the venue's full documented read surface without a bespoke seam per
 * endpoint family. Returns the venue's raw parsed JSON (no normalization) — the
 * venue's reference docs are the source of truth for paths, params and shapes.
 */
export interface VenueRestParams {
  /** Venue id (e.g. 'massive'). Omit to use the only REST-capable connection. */
  provider?: string
  connectionId?: string
  account?: string
  /** Venue REST path, e.g. '/v2/reference/news'. Must be on the venue's allow-list. */
  path: string
  /** Query parameters appended to the request (the key is attached by the host). */
  params?: Record<string, string | number | boolean>
}

/** A change (POST/PUT/PATCH/DELETE) on a connected venue's REST API, for venues whose card
 *  lists `venue writes` (GitHub). The host asks the user to confirm every call. */
export interface VenueSendParams extends VenueRestParams {
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  /** JSON body. */
  body?: unknown
}

/** One tool of a venue's own MCP server, as tools/list describes it. */
export interface McpToolInfo {
  name: string
  description: string
  /** JSON Schema of `args`. */
  inputSchema: Record<string, unknown>
  /** True only when the server marks the tool read-only; anything else asks the user first. */
  readOnly: boolean
  destructive: boolean
}

export interface McpToolsParams {
  provider?: string
  connectionId?: string
  account?: string
  /** Keep only tools whose name or description has every one of these words. */
  query?: string
}

export interface McpCallParams {
  provider?: string
  connectionId?: string
  account?: string
  tool: string
  args?: Record<string, unknown>
}

export interface McpCallResult {
  /** The answer as JSON, or null when the tool answered plain text. */
  data: unknown
  text: string
  /** Files the tool returned (a repository file's contents, …). `blob` is base64. */
  resources: { uri: string; mimeType?: string; text?: string; blob?: string }[]
}

/**
 * A GET against a user-configured "custom API" connection (venue id 'custom_api') —
 * the bring-your-own-API escape hatch for data sources outside the curated catalog.
 * `path` is relative to the CONNECTION's own base URL (set once in the connect
 * form, not something generated code chooses), and the host attaches whatever
 * header/bearer/query auth that connection was configured with. Same shape as
 * VenueRestParams by design (provider/connectionId/account/path/params), but the
 * host has no idea what this arbitrary endpoint returns, so the result is
 * HttpResult ({status,data,text}) rather than raw passthrough JSON.
 */
export interface CustomApiParams {
  /** Always 'custom_api' — kept explicit (rather than defaulted) so a widget with
   *  several custom API connections must say which one it means. */
  provider?: string
  connectionId?: string
  account?: string
  /** Path relative to the connection's base URL, e.g. '/v1/items'. Must start with
   *  '/' and stay under the connection's configured host — the host enforces this,
   *  a widget cannot escape to a different origin via '..' or an absolute URL. */
  path: string
  /** Query parameters appended to the request. */
  params?: Record<string, string | number | boolean>
}

/** The data surface handed to a widget; all calls are mediated by the host. */
export interface WidgetDataApi {
  history(params: DataParams): Promise<Candle[]>
  /**
   * Live candles. The callback receives each tick — and, if the stream dies terminally,
   * ONE final call with `(null, error)`.
   *
   * That error argument exists because a subscribe-only widget previously had no way to know
   * its stream had failed: the host already detected it, but the sandbox only wrote to
   * console.error, so the widget rendered blank forever with no user-visible cause. It is
   * additive — a one-argument callback keeps working and simply ignores it.
   */
  subscribe(params: DataParams, cb: (candle: Candle | null, error?: { message: string }) => void): () => void
  /** Account summary (balance, NAV, margin, P/L) for a connected broker. */
  account(params?: { provider?: string; connectionId?: string; account?: string }): Promise<AccountSummary>
  /** Open positions for a connected broker. */
  positions(params?: { provider?: string; connectionId?: string; account?: string }): Promise<Position[]>
  /** Place a real order on a connected broker. */
  order(params: OrderParams): Promise<OrderResult>
  /** Close an open position on a connected broker. */
  closePosition(params: ClosePositionParams): Promise<OrderResult>
  /** Run read-only SQL against a connected database venue (e.g. ClickHouse). */
  query(params: QueryParams): Promise<QueryResult>
  /** Read a range from a connected SPREADSHEET venue (e.g. Google Sheets) as a
   *  {columns, rows} table. */
  sheet(params: SheetParams): Promise<SheetTable>
  /** List the tabs of a spreadsheet, so a widget can read one by name. */
  sheetTabs(params?: SheetTabsParams): Promise<SheetTab[]>
  /** List events of a connected CALENDAR venue (Google Calendar). READ-ONLY here:
   *  creating/changing events is not available to widgets. */
  calendar(params?: CalendarListParams): Promise<CalendarEvent[]>
  /** Busy intervals in a window (free/busy) for scheduling. */
  calendarBusy(params?: CalendarListParams): Promise<CalendarBusy[]>
  /** List mail threads of a connected MAIL venue (Gmail): the inbox, or a search. READ-ONLY. */
  mail(params?: MailListParams): Promise<{ threads: MailThread[]; nextPageToken: string | null }>
  /** Every message of one mail thread, oldest first (plain text). READ-ONLY. */
  mailThread(params: MailThreadParams): Promise<MailMessage[]>
  /** List chats of a connected CHAT venue (WhatsApp), newest first. READ-ONLY. */
  chats(params?: ChatListParams): Promise<ChatSummary[]>
  /** Messages of one chat, oldest first. READ-ONLY. */
  chatMessages(params: ChatMessagesParams): Promise<ChatMessage[]>
  /** List collections on a connected vector database (e.g. Qdrant). */
  collections(params?: DbSelector): Promise<CollectionInfo[]>
  /** Describe one collection (size, dimensionality, metric). */
  collection(params: { collection: string } & DbSelector): Promise<CollectionInfo>
  /** Nearest-neighbour search on a vector database; returns scored points. */
  search(params: DbSearchParams): Promise<VectorPoint[]>
  /** Fetch vector-database points by id. */
  retrieve(params: DbRetrieveParams): Promise<VectorPoint[]>
  /** Page through a vector collection. */
  scroll(params: DbScrollParams): Promise<DbScrollResult>
  /** Count points in a vector collection (optionally filtered). */
  count(params: DbCountParams): Promise<number>
  /** Insert or overwrite vector-database points. WRITES real data. */
  upsert(params: DbUpsertParams): Promise<DbWriteResult>
  /** Delete vector-database points by id or filter. DESTRUCTIVE. */
  delete(params: DbDeleteParams): Promise<DbWriteResult>
  /** Read a feed of posts/messages/videos from a connected SOCIAL venue (e.g.
   *  Telegram, X, YouTube, Discord). Pass `channel` for a channel/handle feed or
   *  `query` for a keyword search (venues whose card lists `social search`). */
  feed(params: SocialFeedParams): Promise<SocialPost[]>
  /** List real listed option contracts (expirations/strikes) for an underlying, from
   *  a connected venue whose card lists the options-chain capability (e.g. Massive).
   *  Each returned contract's `symbol` is chartable via history()/subscribe(). */
  optionsChain(params: OptionsChainParams): Promise<OptionContract[]>
  /** Macro-economic series (yields, inflation, labor…) from a connected venue
   *  whose card lists the economic-series capability (e.g. Massive). */
  economy(params: EconomicParams): Promise<EconomicRow[]>
  /** Raw read-only GET on a connected venue's REST API (key attached host-side);
   *  returns the venue's raw JSON. See VenueRestParams. */
  venueGet(params: VenueRestParams): Promise<unknown>
  /** Change something through a connected venue's REST API (GitHub). WRITES real data:
   *  the host asks the user to confirm each call. Null when the venue answers no body. */
  venueSend(params: VenueSendParams): Promise<unknown>
  /** List the tools of a connected venue's MCP server (GitHub). */
  mcpTools(params?: McpToolsParams): Promise<McpToolInfo[]>
  /** Call one MCP tool. A tool that is not read-only asks the user to confirm first. */
  mcpCall(params: McpCallParams): Promise<McpCallResult>
  /** Scrape a web page through a connected SCRAPING venue (e.g. Firecrawl); the
   *  venue's own service fetches the target, not the host. See ScrapeParams. */
  scrape(params: ScrapeParams): Promise<ScrapeResult>
  /** GET a path against a user-configured "custom API" connection. See CustomApiParams. */
  customApi(params: CustomApiParams): Promise<HttpResult>
  /** Read a public, keyless HTTP API and return the parsed body. See HttpParams. */
  http(params: HttpParams): Promise<HttpResult>
  /** Fetch a BINARY asset and return a `blob:` URL any loader can consume — a .glb/
   *  .gltf model, a .wasm module, a font file, a zip. The two other asset paths both
   *  fail on such a file: ctx.image()/ctx.video() require an image/media content-type,
   *  and ctx.data.http() decodes as UTF-8, which corrupts every byte that is not valid
   *  text. The object URL is revoked when the widget tears down. */
  asset(params: string | { url: string, cacheSeconds?: number, timeoutMs?: number }): Promise<string>
}

/**
 * A request to a public, keyless HTTP API.
 *
 * WHY THIS EXISTS. Widget code cannot reach an arbitrary host: the sandbox's connect-src
 * allows only this app's own origin and the module CDNs, so fetch / XHR / WebSocket /
 * EventSource / sendBeacon against anywhere else fail inside the iframe. That is
 * deliberate, but it left a real gap: the only way to get data was a venue with a
 * hand-written adapter, so any request for public data the connector registry does not
 * cover — a government statistics endpoint, a public JSON feed, an open weather or FX
 * API — was simply impossible. The codegen prompt did not say so, the linter did not
 * catch it, and the UI cheerfully showed a "Custom source — this widget fetches its own
 * data" row for code that could never run. Widgets asked for open APIs and silently
 * produced nothing.
 *
 * So the request goes the same way every other datum does: the widget asks the HOST, and
 * the host performs it through the Nitro proxy, where the SSRF rules are enforced.
 *
 * Constrained on purpose (enforced server-side, never here):
 *  * GET or POST only — POST exists for the query APIs whose query does not fit in a URL
 *    (Overpass QL, SPARQL, GraphQL, ArcGIS `query`). No other verb: PUT/DELETE/PATCH
 *    against someone else's public API is not a widget's business.
 *  * https only, public hosts only: no localhost/loopback, no private or link-local
 *    ranges, no cloud metadata endpoints. That is an SSRF boundary, not a style rule.
 *  * No credentials of any kind are attached. This is for KEYLESS data; anything needing
 *    auth belongs in a Connection, where the secret stays in the vault.
 *  * Response size and time are capped, and GET responses are briefly cached + coalesced
 *    so ten widgets polling one endpoint make one request.
 */
export interface HttpParams {
  /** Absolute https URL. */
  url: string
  /** Expected body shape. 'json' parses and returns an object; 'text' returns a string.
   *  Defaults to 'json', falling back to text when the body is not valid JSON.
   *  'binary' returns `base64` + `contentType` instead and is the only mode that
   *  survives bytes which are not valid UTF-8 — prefer ctx.data.asset(), which wraps
   *  it and hands back a ready-to-use blob: URL. */
  as?: 'json' | 'text' | 'binary'
  /** Request headers, restricted to a safe read-only subset (Accept, Accept-Language,
   *  X-Tenant for multi-tenant public APIs such as LiveTrail). Anything resembling a
   *  credential is dropped server-side. */
  headers?: Record<string, string>
  /** Cache TTL hint in seconds. The proxy clamps it; passing 0 asks for no caching.
   *  Ignored for POST, which is never cached (the query is in the body, not the key). */
  cacheSeconds?: number
  /** 'GET' (default) or 'POST'. */
  method?: 'GET' | 'POST'
  /** POST body. A string is sent verbatim — which is what a SPARQL query or an Overpass
   *  QL program is, and JSON-encoding it would corrupt it. Anything else is
   *  JSON-encoded. Size-capped server-side. */
  body?: unknown
  /** Upstream timeout override in ms, clamped server-side to [1000, 30000]. Raise it for
   *  a one-shot analytical query that legitimately runs long; leave it alone for
   *  anything that polls, where a hung request is worse than none. */
  timeoutMs?: number
}

export interface HttpResult {
  /** Upstream HTTP status. Non-2xx is RETURNED, not thrown, so a widget can render a
   *  meaningful "the API said 404" state instead of dying. */
  status: number
  /** Parsed JSON (when `as: 'json'` and the body parsed) — otherwise null. */
  data: unknown
  /** Raw body text, always present (capped). */
  text: string
  /** True when this response came from the proxy's short-lived cache. */
  cached?: boolean
  /** `as: 'binary'` only — the body, base64-encoded. */
  base64?: string
  /** `as: 'binary'` only — the upstream content-type, for rebuilding a Blob. */
  contentType?: string
}

/** Declarative, model-facing addressing spec for a venue: how its instruments and
 *  intervals are written. Lives on the provider adapter (the single source of
 *  truth) so the codegen capability card can never drift from the runtime. */
export interface ProviderSpec {
  /** One line on how instruments are written, e.g. 'concatenated, no separator'. */
  symbolFormat: string
  /** A few real symbols in the venue's own format. */
  symbolExamples: string[]
  /** Interval strings the venue accepts (mapped to its own granularity internally). */
  intervals: string[]
}
