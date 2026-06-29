// Pure, browser-safe Binance helpers shared by the provider adapter
// (`./providers`) and unit tests. Anything that needs the secret key (HMAC
// signing) or the REST base URLs lives server-side in `server/utils/binance.ts`
// — never import that here.

import type { OrderParams, OrderResult } from './widgetContract'
import { numOr } from './num'

/** Which Binance market a connection account targets. A connection discovers one
 *  account per reachable market; the widget picks via the `account` param. */
export type BinanceMarket = 'spot' | 'futures'

/** Discovered-account ids, used as the `account` selector a widget targets. */
export const SPOT_ACCOUNT = 'spot'
export const USDM_ACCOUNT = 'usdm'

/** BTC/USDT, btc-usdt, BTCUSDT -> BTCUSDT (Binance symbols carry no separator). */
export function binanceSymbol(symbol: string): string {
  return (symbol || 'BTCUSDT').replace(/[\/\-_\s]/g, '').toUpperCase()
}

/** Which market a discovered account id maps to. The validator names the futures
 *  account 'usdm'; everything else (incl. 'spot', or a null/legacy account that
 *  resolves to spot) is the spot market. */
export function marketForAccount(accountId?: string): BinanceMarket {
  return accountId === USDM_ACCOUNT ? 'futures' : 'spot'
}

// Common quote assets, longest-first so 'FDUSD' wins over 'USD' when stripping
// the base asset from a concatenated symbol (e.g. ETHFDUSD -> ETH).
const QUOTE_ASSETS = ['FDUSD', 'USDT', 'USDC', 'TUSD', 'BUSD', 'USD', 'BTC', 'ETH', 'BNB', 'EUR', 'TRY']

/** Base asset of a symbol by stripping a known quote suffix (BTCUSDT -> BTC). */
export function baseAssetOf(symbol: string): string {
  const s = binanceSymbol(symbol)
  for (const q of QUOTE_ASSETS) {
    if (s.length > q.length && s.endsWith(q)) return s.slice(0, -q.length)
  }
  return s
}

/** Build Binance order parameters (pre-signature) from a widget OrderParams.
 *  Signed `units` -> side + absolute quantity; limit orders carry price + TIF.
 *  Throws on zero units or a limit order without a price. */
export function binanceOrderParams(params: OrderParams): Record<string, string | number> {
  if (!Number.isFinite(params.units) || params.units === 0) {
    throw new Error('Order units must be non-zero')
  }
  const isLimit = params.type === 'limit'
  if (isLimit && !params.price) throw new Error('Limit orders require a price')
  const out: Record<string, string | number> = {
    symbol: binanceSymbol(params.symbol),
    side: params.units > 0 ? 'BUY' : 'SELL',
    type: isLimit ? 'LIMIT' : 'MARKET',
    quantity: Math.abs(params.units)
  }
  if (isLimit) {
    out.price = params.price as number
    out.timeInForce = params.tif || 'GTC'
  }
  return out
}

// Binance order status -> the normalized OrderResult status.
const STATUS_MAP: Record<string, OrderResult['status']> = {
  FILLED: 'filled',
  NEW: 'pending',
  PARTIALLY_FILLED: 'pending',
  CANCELED: 'cancelled',
  PENDING_CANCEL: 'cancelled',
  EXPIRED: 'cancelled',
  REJECTED: 'rejected'
}

interface BinanceFill {
  price?: string | number
  qty?: string | number
}

/** The fields we read off a Binance order/cancel response (spot and futures). */
export interface BinanceOrderResponse {
  symbol?: string
  orderId?: number | string
  status?: string
  side?: string
  executedQty?: string | number
  origQty?: string | number
  cummulativeQuoteQty?: string | number
  avgPrice?: string | number
  fills?: BinanceFill[]
}

/** Average fill price: futures returns `avgPrice`; spot returns per-fill prices
 *  (or `cummulativeQuoteQty / executedQty`). Undefined when not yet filled. */
function avgFillPrice(res: BinanceOrderResponse): number | undefined {
  const avg = numOr(res.avgPrice, 0)
  if (avg > 0) return avg
  const fills = res.fills ?? []
  if (fills.length) {
    let notional = 0
    let qty = 0
    for (const f of fills) {
      const p = numOr(f.price, 0)
      const q = numOr(f.qty, 0)
      notional += p * q
      qty += q
    }
    if (qty > 0) return notional / qty
  }
  const exec = numOr(res.executedQty, 0)
  const quote = numOr(res.cummulativeQuoteQty, 0)
  if (exec > 0 && quote > 0) return quote / exec
  return undefined
}

/** Map a Binance order / cancel / close response to the normalized OrderResult.
 *  Units are signed by side (BUY positive, SELL negative). */
export function mapBinanceOrderResult(res: BinanceOrderResponse): OrderResult {
  const filled = numOr(res.executedQty, 0) || numOr(res.origQty, 0)
  const signed = res.side === 'SELL' ? -filled : filled
  return {
    provider: 'binance',
    status: STATUS_MAP[String(res.status ?? '').toUpperCase()] ?? 'unknown',
    orderId: res.orderId != null ? String(res.orderId) : undefined,
    instrument: String(res.symbol ?? ''),
    units: signed,
    price: avgFillPrice(res)
  }
}
