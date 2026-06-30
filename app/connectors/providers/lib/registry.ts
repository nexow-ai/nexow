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
import { alpaca } from '../alpaca'
import { alphaVantage } from '../alpha-vantage'
import { binance } from '../binance'
import { coinbase } from '../coinbase'
import { bitmex } from '../bitmex'
import { interactiveBrokers } from '../interactive-brokers'
import { intrinio } from '../intrinio'

export const PROVIDERS: Record<string, MarketProvider> = { oanda, fxcm, alpaca, alpha_vantage: alphaVantage, binance, coinbase, bitmex, interactive_brokers: interactiveBrokers, intrinio }
export const PROVIDER_LIST: MarketProvider[] = [oanda, fxcm, alpaca, alphaVantage, binance, coinbase, bitmex, interactiveBrokers, intrinio]

/** Resolve which provider a data request targets when none is specified. */
export function defaultProviderFor(symbol: string): string {
  // Binance symbols are never underscored; OANDA instruments conventionally are.
  return /_/.test(symbol || '') ? 'oanda' : 'binance'
}
