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

/** The data surface handed to a widget; all calls are mediated by the host. */
export interface WidgetDataApi {
  history(params: DataParams): Promise<Candle[]>
  subscribe(params: DataParams, cb: (candle: Candle) => void): () => void
  /** Account summary (balance, NAV, margin, P/L) for a connected broker. */
  account(params?: { provider?: string; connectionId?: string; account?: string }): Promise<AccountSummary>
  /** Open positions for a connected broker. */
  positions(params?: { provider?: string; connectionId?: string; account?: string }): Promise<Position[]>
  /** Place a real order on a connected broker. */
  order(params: OrderParams): Promise<OrderResult>
  /** Close an open position on a connected broker. */
  closePosition(params: ClosePositionParams): Promise<OrderResult>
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
