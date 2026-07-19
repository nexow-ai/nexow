// The Copilot tool surface: the Anthropic server tools (web_search), the client
// tool definitions the model can call, and a dependency-injected executor that maps
// each call onto the app's REAL capabilities (connections, widgets, trading).
//
// Everything the model can DO flows through here. The executor takes its app deps by
// injection (not by importing the composables) so this module stays pure and the
// executor can be unit-tested with fakes — in particular that place_order /
// close_position NEVER execute without the order-confirmation dialog approving.
//
// Result convention: every tool returns { content, isError?, meta? }. `content` is
// the compact, model-facing text (capped so results don't blow the token budget);
// `meta` is structured data the timeline card can render.

import type { MarketProvider, ProviderConnection } from '~/connections'
import type {
  ClosePositionParams,
  DataParams,
  DbSearchParams,
  OrderParams,
  QueryParams,
  SocialFeedParams
} from '~/connections/contract'
import type { ToolDef, ToolExecutor, ToolResult, ServerToolSpec } from './copilotAgentLoop'

// ───────────────────────────── server tools ──────────────────────────────

/** Anthropic's native web search (runs server-side; bills to the user's key). */
export const COPILOT_SERVER_TOOLS: ServerToolSpec[] = [
  { type: 'web_search_20260209', name: 'web_search', max_uses: 5 }
]

// ───────────────────────────── client tools ──────────────────────────────

/** A capability card as produced by useConnections().providerInfo(). */
export interface CopilotProviderCard {
  id: string
  name: string
  connected: boolean
  description?: string
  capabilities: { data: boolean, account: boolean, trading: boolean, query: boolean, vector: boolean, social: boolean }
  spec?: unknown
}

export interface CopilotWidgetInfo {
  id: string
  title: string
  kind?: string
}

/** The order-confirmation request shape (matches useOrderConfirm.requestOrderConfirm). */
export interface OrderConfirmRequest {
  kind: 'order' | 'closePosition'
  venue: string
  account?: string
  symbol: string
  side?: 'buy' | 'sell' | 'long' | 'short'
  units?: number
  type?: 'market' | 'limit'
  price?: number
}

/** Everything the executor needs from the app, injected so this module imports no
 *  composables and stays testable. */
export interface CopilotToolDeps {
  providerInfo: () => CopilotProviderCard[]
  runtimeConnFor: (venueId: string, opts?: { connectionId?: string, account?: string }) => ProviderConnection | null
  providers: Record<string, MarketProvider>
  /** Venue ids the user has a connection for (drives capability auto-resolution). */
  connectedVenueIds: () => string[]
  /** Default market venue for a symbol shape (registry's defaultProviderFor). */
  defaultProviderFor: (symbol: string) => string
  listWidgets: () => CopilotWidgetInfo[]
  getWidgetState: (id: string) => Promise<unknown>
  /** Generate a widget from a prompt and add it to the dashboard. */
  createWidget: (prompt: string, title?: string) => Promise<{ id: string, title: string }>
  /** Host-side trade confirmation dialog — returns true only if the user approves. */
  requestOrderConfirm: (req: OrderConfirmRequest) => Promise<boolean>
}

/** Whether client tool groups are wired for this session (each defaults on). */
export interface CopilotToolScope {
  /** Connection/data tools (SQL, market history, social, vector, account read). */
  connectors?: boolean
  /** Dashboard widget tools (list, read, create). */
  widgets?: boolean
  /** place_order / close_position — requires connectors. */
  trading?: boolean
}

/** The client tool defs offered to the model. Groups can be toggled off in prefs. */
export function copilotClientTools(scope: CopilotToolScope = {}): ToolDef[] {
  const connectors = scope.connectors !== false
  const widgets = scope.widgets !== false
  const trading = scope.trading === true && connectors

  const tools: ToolDef[] = []

  if (connectors) {
    tools.push(
      {
        name: 'list_connections',
        description: 'List the venues the user has connected and what each can do (market data, SQL, social feeds, vector search, broker account, trading). Call this when you are unsure which venue can serve a request.',
        input_schema: { type: 'object', properties: {} }
      },
      {
        name: 'query_database',
        description: 'Run a READ-ONLY SQL query (SELECT/WITH/SHOW/DESCRIBE) against a connected SQL database such as ClickHouse or Postgres. Use for aggregates, lookups, and schema questions.',
        input_schema: {
          type: 'object',
          properties: {
            sql: { type: 'string', description: 'The read-only SQL to run.' },
            venueId: { type: 'string', description: 'Which connected DB venue (e.g. "clickhouse"). Omit to use the only connected database.' },
            limit: { type: 'number', description: 'Max rows to return (host clamps to a safe maximum).' }
          },
          required: ['sql']
        }
      },
      {
        name: 'market_history',
        description: 'Fetch historical OHLC candles for a symbol from a connected market venue. Use for price history, ranges, and computing returns.',
        input_schema: {
          type: 'object',
          properties: {
            symbol: { type: 'string', description: "Instrument in the venue's format (e.g. 'EUR_USD', 'BTCUSDT')." },
            interval: { type: 'string', description: "Candle interval, e.g. '1m','5m','1h','4h','1d'." },
            limit: { type: 'number', description: 'Number of candles (most recent).' },
            venueId: { type: 'string', description: 'Which market venue. Omit to pick by symbol shape.' }
          },
          required: ['symbol']
        }
      },
      {
        name: 'social_feed',
        description: 'Read or search a social feed from a connected social venue (X/Twitter, YouTube, Telegram, Discord). Pass `channel` for a channel/handle feed or `query` for a keyword search (venues that support search).',
        input_schema: {
          type: 'object',
          properties: {
            venueId: { type: 'string', description: 'Which social venue (e.g. "twitter", "youtube", "telegram").' },
            channel: { type: 'string', description: 'Channel / handle / chat to read from.' },
            query: { type: 'string', description: 'Keyword search (X / YouTube).' },
            limit: { type: 'number', description: 'Max items.' }
          },
          required: []
        }
      },
      {
        name: 'vector_search',
        description: 'Search or browse a connected vector database (e.g. Qdrant). With no `vector`/`id`, lists collections or scrolls the given collection. Semantic text search needs a precomputed embedding vector.',
        input_schema: {
          type: 'object',
          properties: {
            venueId: { type: 'string', description: 'Which vector venue (e.g. "qdrant").' },
            collection: { type: 'string', description: 'Collection name. Omit to list collections.' },
            vector: { type: 'array', items: { type: 'number' }, description: 'Query embedding vector.' },
            id: { type: 'string', description: 'Search by an existing point id.' },
            limit: { type: 'number', description: 'Max results.' }
          },
          required: []
        }
      },
      {
        name: 'account_snapshot',
        description: "Read a connected broker's balance/NAV and open positions (READ-ONLY). Use to answer questions about the user's account.",
        input_schema: {
          type: 'object',
          properties: {
            venueId: { type: 'string', description: 'Which broker venue (e.g. "oanda"). Omit to use the only connected broker.' },
            account: { type: 'string', description: 'A specific sub-account.' }
          },
          required: []
        }
      }
    )
  }

  if (widgets) {
    tools.push(
      {
        name: 'list_widgets',
        description: 'List the widgets currently on the dashboard (id, title). Use to see what the user is looking at.',
        input_schema: { type: 'object', properties: {} }
      },
      {
        name: 'read_widget',
        description: "Read one widget's current runtime state (its saved selections/data). Use to answer questions about a specific widget.",
        input_schema: {
          type: 'object',
          properties: { widgetId: { type: 'string', description: 'The widget id (from list_widgets).' } },
          required: ['widgetId']
        }
      },
      {
        name: 'create_widget',
        description: 'Generate a new widget from a natural-language description and add it to the dashboard. Use when the user asks to build, chart, or visualize something.',
        input_schema: {
          type: 'object',
          properties: {
            prompt: { type: 'string', description: 'What the widget should show/do — be specific about data, venue, and layout.' },
            title: { type: 'string', description: 'Optional widget title.' }
          },
          required: ['prompt']
        }
      }
    )
  }

  if (trading) {
    tools.push(
      {
        name: 'place_order',
        description: 'Submit an order on a connected broker. This ALWAYS opens a confirmation dialog and only executes if the user approves. Never call this unless the user asked to trade.',
        input_schema: {
          type: 'object',
          properties: {
            venueId: { type: 'string', description: 'Broker venue (e.g. "oanda"). Omit to use the only connected broker.' },
            account: { type: 'string', description: 'A specific sub-account.' },
            symbol: { type: 'string', description: 'Instrument to trade.' },
            side: { type: 'string', enum: ['buy', 'sell'], description: 'buy = long, sell = short.' },
            units: { type: 'number', description: 'Quantity (absolute, positive).' },
            type: { type: 'string', enum: ['market', 'limit'], description: "Order type (default 'market')." },
            price: { type: 'number', description: 'Limit price (required for limit orders).' }
          },
          required: ['symbol', 'side', 'units']
        }
      },
      {
        name: 'close_position',
        description: 'Close an open position on a connected broker. ALWAYS opens a confirmation dialog and only executes if the user approves.',
        input_schema: {
          type: 'object',
          properties: {
            venueId: { type: 'string', description: 'Broker venue.' },
            account: { type: 'string', description: 'A specific sub-account.' },
            symbol: { type: 'string', description: 'Instrument whose position to close.' },
            side: { type: 'string', enum: ['long', 'short'], description: 'Which side to close; omit for the whole position.' }
          },
          required: ['symbol']
        }
      }
    )
  }

  return tools
}

// ───────────────────────────── the executor ──────────────────────────────

/** Cap a value's JSON so a big result never blows the token budget. */
function capJson(value: unknown, maxChars = 6000): string {
  let s: string
  try {
    s = JSON.stringify(value)
  } catch {
    s = String(value)
  }
  return s.length > maxChars ? `${s.slice(0, maxChars)}… (truncated)` : s
}

type Capability = 'query' | 'fetchFeed' | 'vectorSearch' | 'fetchAccount' | 'placeOrder' | 'closePosition'

/** Build the executor the agent loop calls for each client tool. */
export function makeCopilotExecutor(deps: CopilotToolDeps): ToolExecutor {
  /** Resolve a venue that has `capability`, honoring an explicit id or scanning
   *  connected venues (mirrors useWidgetBridge.resolveCapable). */
  function resolveCapable(explicit: string | undefined, capability: Capability): { venueId: string, provider: MarketProvider, conn: ProviderConnection | null } {
    if (explicit) {
      const provider = deps.providers[explicit]
      if (!provider) throw new Error(`Unknown venue: ${explicit}`)
      if (!provider[capability]) throw new Error(`${provider.name} does not support this operation`)
      return { venueId: explicit, provider, conn: deps.runtimeConnFor(explicit) }
    }
    for (const id of deps.connectedVenueIds()) {
      const provider = deps.providers[id]
      if (provider && provider[capability]) return { venueId: id, provider, conn: deps.runtimeConnFor(id) }
    }
    const hint =
      capability === 'query' ? 'a database (e.g. ClickHouse)'
      : capability === 'vectorSearch' ? 'a vector database (e.g. Qdrant)'
      : capability === 'fetchFeed' ? 'a social account (e.g. Telegram, X)'
      : 'a broker (e.g. OANDA)'
    throw new Error(`No connected venue for this. Ask the user to connect ${hint} in the Connections panel.`)
  }

  return async function executeTool(name, input): Promise<ToolResult> {
    try {
      switch (name) {
        case 'list_connections': {
          const cards = deps.providerInfo()
          const connected = cards.filter((c) => c.connected)
          return {
            content: connected.length
              ? `Connected venues:\n${connected.map((c) => `- ${c.id} (${c.name}): ${Object.entries(c.capabilities).filter(([, v]) => v).map(([k]) => k).join(', ')}`).join('\n')}`
              : 'No venues are connected. Tell the user to open the Connections panel to add one.',
            meta: { connected }
          }
        }

        case 'query_database': {
          const { provider, conn } = resolveCapable(input.venueId as string | undefined, 'query')
          const params: QueryParams = { sql: String(input.sql ?? ''), provider: provider.id, limit: input.limit as number | undefined }
          const res = await provider.query!(params, conn)
          return { content: `Returned ${res.rowCount} row(s). Columns: ${res.columns.join(', ')}.\n${capJson(res.rows)}`, meta: { columns: res.columns, rowCount: res.rowCount, rows: res.rows.slice(0, 50) } }
        }

        case 'market_history': {
          const symbol = String(input.symbol ?? '')
          const venueId = (input.venueId as string | undefined) || deps.defaultProviderFor(symbol)
          const provider = deps.providers[venueId]
          if (!provider) throw new Error(`Unknown market venue: ${venueId}`)
          const conn = deps.runtimeConnFor(venueId)
          const params: DataParams = { symbol, interval: input.interval as string | undefined, limit: (input.limit as number | undefined) ?? 200, provider: venueId }
          const candles = await provider.fetchHistory(params, conn)
          const first = candles[0]
          const last = candles[candles.length - 1]
          return {
            content: candles.length
              ? `${candles.length} candles for ${symbol} on ${venueId}. First close ${first?.close}, last close ${last?.close}.\n${capJson(candles.slice(-100))}`
              : `No candles returned for ${symbol} on ${venueId}.`,
            meta: { venueId, symbol, count: candles.length, candles: candles.slice(-100) }
          }
        }

        case 'social_feed': {
          const { provider, conn } = resolveCapable(input.venueId as string | undefined, 'fetchFeed')
          const params: SocialFeedParams = { provider: provider.id, channel: input.channel as string | undefined, query: input.query as string | undefined, limit: (input.limit as number | undefined) ?? 25 }
          const posts = await provider.fetchFeed!(params, conn)
          return { content: `${posts.length} post(s) from ${provider.id}.\n${capJson(posts)}`, meta: { venueId: provider.id, count: posts.length, posts } }
        }

        case 'vector_search': {
          const { provider, conn } = resolveCapable(input.venueId as string | undefined, 'vectorSearch')
          const collection = input.collection as string | undefined
          if (!collection) {
            const cols = provider.listCollections ? await provider.listCollections(conn) : []
            return { content: `Collections on ${provider.id}:\n${capJson(cols)}`, meta: { venueId: provider.id, collections: cols } }
          }
          const vector = input.vector as number[] | undefined
          const id = input.id as string | number | undefined
          if (vector || id != null) {
            const params: DbSearchParams = { collection, vector, id, limit: (input.limit as number | undefined) ?? 10 }
            const points = await provider.vectorSearch!(params, conn)
            return { content: `${points.length} match(es) in ${collection}.\n${capJson(points)}`, meta: { venueId: provider.id, collection, points } }
          }
          // No query vector: browse the first page so the model can inspect the data.
          const page = provider.vectorScroll ? await provider.vectorScroll({ collection, limit: (input.limit as number | undefined) ?? 20 }, conn) : { points: [], nextOffset: null }
          return { content: `First points of ${collection} (no query vector given; semantic text search needs an embedding):\n${capJson(page.points)}`, meta: { venueId: provider.id, collection, points: page.points } }
        }

        case 'account_snapshot': {
          const { provider, conn } = resolveCapable(input.venueId as string | undefined, 'fetchAccount')
          const account = await provider.fetchAccount!(conn)
          const positions = provider.fetchPositions ? await provider.fetchPositions(conn) : []
          return { content: `Account on ${provider.id}: balance ${account.balance} ${account.currency}, NAV ${account.nav}, ${positions.length} open position(s).\n${capJson({ account, positions })}`, meta: { venueId: provider.id, account, positions } }
        }

        case 'list_widgets': {
          const widgets = deps.listWidgets()
          return { content: widgets.length ? `Widgets on the dashboard:\n${widgets.map((w) => `- ${w.id}: ${w.title}`).join('\n')}` : 'No widgets on the dashboard yet.', meta: { widgets } }
        }

        case 'read_widget': {
          const state = await deps.getWidgetState(String(input.widgetId ?? ''))
          return { content: `Widget state:\n${capJson(state)}`, meta: { widgetId: input.widgetId, state } }
        }

        case 'create_widget': {
          const prompt = String(input.prompt ?? '').trim()
          if (!prompt) throw new Error('create_widget requires a prompt')
          const title = typeof input.title === 'string' ? input.title.trim() || undefined : undefined
          const created = await deps.createWidget(prompt, title)
          return { content: `Created and added the widget "${created.title}" to the dashboard.`, meta: created }
        }

        case 'place_order': {
          const { provider, conn } = resolveCapable(input.venueId as string | undefined, 'placeOrder')
          const symbol = String(input.symbol ?? '')
          const side = input.side === 'sell' ? 'sell' : 'buy'
          const magnitude = Math.abs(Number(input.units ?? 0))
          const type = input.type === 'limit' ? 'limit' : 'market'
          const price = input.price as number | undefined
          const account = input.account as string | undefined
          const ok = await deps.requestOrderConfirm({ kind: 'order', venue: provider.id, account, symbol, side, units: magnitude, type, price })
          if (!ok) return { content: 'Order not placed — the user declined the confirmation.', meta: { declined: true } }
          const params: OrderParams = { provider: provider.id, account, symbol, units: side === 'sell' ? -magnitude : magnitude, type, price }
          const result = await provider.placeOrder!(params, conn)
          return { content: `Order ${result.status}: ${result.units} ${result.instrument}${result.price != null ? ` @ ${result.price}` : ''}${result.reason ? ` (${result.reason})` : ''}.`, meta: { result } }
        }

        case 'close_position': {
          const { provider, conn } = resolveCapable(input.venueId as string | undefined, 'closePosition')
          const symbol = String(input.symbol ?? '')
          const side = input.side === 'long' || input.side === 'short' ? input.side : undefined
          const account = input.account as string | undefined
          const ok = await deps.requestOrderConfirm({ kind: 'closePosition', venue: provider.id, account, symbol, side })
          if (!ok) return { content: 'Position not closed — the user declined the confirmation.', meta: { declined: true } }
          const params: ClosePositionParams = { provider: provider.id, account, symbol, side }
          const result = await provider.closePosition!(params, conn)
          return { content: `Close ${result.status}: ${result.units} ${result.instrument}${result.reason ? ` (${result.reason})` : ''}.`, meta: { result } }
        }

        default:
          return { content: `Unknown tool: ${name}`, isError: true }
      }
    } catch (e) {
      return { content: `Error: ${e instanceof Error ? e.message : String(e)}`, isError: true }
    }
  }
}

/** A short mono "command" title for the timeline step. */
export function copilotToolTitle(name: string): string {
  switch (name) {
    case 'web_search': return 'web.search'
    case 'list_connections': return 'connections.list'
    case 'query_database': return 'db.query'
    case 'market_history': return 'market.history'
    case 'social_feed': return 'social.feed'
    case 'vector_search': return 'vector.search'
    case 'account_snapshot': return 'broker.account'
    case 'list_widgets': return 'widgets.list'
    case 'read_widget': return 'widget.read'
    case 'create_widget': return 'widget.create'
    case 'place_order': return 'broker.order'
    case 'close_position': return 'broker.close'
    default: return name
  }
}

/** Map a tool name → a UI "kind" (icon/category) for the timeline. */
export function copilotToolKind(name: string): string {
  switch (name) {
    case 'web_search': return 'search'
    case 'query_database': return 'db'
    case 'market_history': return 'market'
    case 'social_feed': return 'social'
    case 'vector_search': return 'vector'
    case 'account_snapshot': return 'account'
    case 'list_widgets':
    case 'read_widget': return 'widget'
    case 'create_widget': return 'build'
    case 'place_order':
    case 'close_position': return 'trade'
    case 'list_connections': return 'plug'
    default: return 'tool'
  }
}
