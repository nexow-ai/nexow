// The connector registry — the executable adapters keyed by venue id. A venue is
// truly `available` iff its catalog status is `available` AND it appears here
// (connectionCatalog derives this). Add a new broker/exchange/data provider by
// dropping a file next to this one and registering it below.
//
// UI order lists OANDA first (per product order); binance is the keyless default
// data source.

import type { MarketProvider } from './types'
import { oanda } from '../oanda'
import { fxcm } from '../fxcm'
import { lmax } from '../lmax'
import { lmaxDigital } from '../lmax-digital'
import { alpaca } from '../alpaca'
import { alphaVantage } from '../alpha-vantage'
import { binance } from '../binance'
import { coinbase } from '../coinbase'
import { kraken } from '../kraken'
import { bitmex } from '../bitmex'
import { deribit } from '../deribit'
import { interactiveBrokers } from '../interactive-brokers'
import { intrinio } from '../intrinio'
import { iqfeed } from '../iqfeed'
import { tradestation } from '../tradestation'
import { rithmic } from '../rithmic'
import { polygon } from '../polygon'
import { kalshi } from '../kalshi'
import { polymarket } from '../polymarket'
import { tradingEconomics } from '../trading-economics'
import { clickhouse } from '../clickhouse'
import { postgres } from '../postgres'
import { qdrant } from '../qdrant'
import { telegram } from '../telegram'
import { x } from '../x'
import { youtube } from '../youtube'
import { discord } from '../discord'
import { spotify } from '../spotify'
import { browserbase } from '../browserbase'

export const PROVIDERS: Record<string, MarketProvider> = { oanda, fxcm, lmax, lmax_digital: lmaxDigital, alpaca, alpha_vantage: alphaVantage, binance, coinbase, kraken, bitmex, deribit, interactive_brokers: interactiveBrokers, intrinio, iqfeed, tradestation, rithmic, polygon_io: polygon, kalshi, polymarket, trading_economics: tradingEconomics, clickhouse, postgres, qdrant, telegram, twitter: x, youtube, discord, spotify, browserbase }
export const PROVIDER_LIST: MarketProvider[] = [oanda, fxcm, lmax, lmaxDigital, alpaca, alphaVantage, binance, coinbase, kraken, bitmex, deribit, interactiveBrokers, intrinio, iqfeed, tradestation, rithmic, polygon, kalshi, polymarket, tradingEconomics, clickhouse, postgres, qdrant, telegram, x, youtube, discord, spotify, browserbase]

/** Resolve which provider a data request targets when none is specified. */
export function defaultProviderFor(symbol: string): string {
  // Binance symbols are never underscored; OANDA instruments conventionally are.
  return /_/.test(symbol || '') ? 'oanda' : 'binance'
}
