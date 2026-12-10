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
import { okx } from '../okx'
import { bybit } from '../bybit'
import { kucoin } from '../kucoin'
import { hyperliquid } from '../hyperliquid'
import { interactiveBrokers } from '../interactive-brokers'
import { intrinio } from '../intrinio'
import { iqfeed } from '../iqfeed'
import { tradestation } from '../tradestation'
import { rithmic } from '../rithmic'
import { charlesSchwab } from '../charles-schwab'
import { tastytrade } from '../tastytrade'
import { tradovate } from '../tradovate'
import { topstepx } from '../topstepx'
import { metaapi } from '../metaapi'
import { ctrader } from '../ctrader'
import { tradelocker } from '../tradelocker'
import { matchTrader } from '../match-trader'
import { dxtrade } from '../dxtrade'
import { saxoBank } from '../saxo-bank'
import { robinhood } from '../robinhood'
import { kalshi } from '../kalshi'
import { polymarket } from '../polymarket'
import { jupiter } from '../jupiter'
import { pancakeswap } from '../pancakeswap'
import { curveFinance } from '../curve-finance'
import { predictit } from '../predictit'
import { dome } from '../dome'
import { ccxt } from '../ccxt'
import { tradingEconomics } from '../trading-economics'
import { finnhub } from '../finnhub'
import { twelveData } from '../twelve-data'
import { eodhd } from '../eodhd'
import { massive } from '../massive'
import { databento } from '../databento'
import { clickhouse } from '../clickhouse'
import { postgres } from '../postgres'
import { mysql } from '../mysql'
import { mongodb } from '../mongodb'
import { snowflake } from '../snowflake'
import { bigquery } from '../bigquery'
import { googleSheets } from '../google-sheets'
import { qdrant } from '../qdrant'
import { weaviate } from '../weaviate'
import { pinecone } from '../pinecone'
import { milvus } from '../milvus'
import { telegram } from '../telegram'
import { googleCalendar } from '../google-calendar'
import { gmail } from '../gmail'
import {
  googleAnalytics,
  googleContacts,
  googleDocs,
  googleSearchConsole,
  googleSlides,
  googleTasks,
  youtubeStudio
} from '../google-pack'
import { whatsapp } from '../whatsapp'
import { x } from '../x'
import { youtube } from '../youtube'
import { discord } from '../discord'
import { spotify } from '../spotify'
import { reddit } from '../reddit'
import { hackernews } from '../hackernews'
import { bluesky } from '../bluesky'
import { mastodon } from '../mastodon'
import { lemmy } from '../lemmy'
import { devto } from '../devto'
import { strava } from '../strava'
import { browserbase } from '../browserbase'
import { customApi } from '../custom-api'
import { metamask } from '../metamask'
import { phantom } from '../phantom'
import { coinbaseWallet } from '../coinbase-wallet'
import { trustWallet } from '../trust-wallet'
import { ledger } from '../ledger'
import { WATCH_WALLET_PROVIDERS } from '../watchWallets'
import { openMeteo } from '../open-meteo'
import { frankfurter } from '../frankfurter'
import { worldBank } from '../world-bank'
import { usgsEarthquake } from '../usgs-earthquake'
import { wikipedia } from '../wikipedia'
import { nagerDate } from '../nager-date'
import { fred } from '../fred'
import { nasa } from '../nasa'
import { openaq } from '../openaq'
import { guardian } from '../guardian'
import { MONITORING_PROVIDERS } from '../monitoring'
import { tradier } from '../tradier'
import { etoro } from '../etoro'
import { PRODUCTIVITY_PROVIDERS } from '../productivity'
import { WAREHOUSE_PROVIDERS } from '../warehouses'
import { PAYMENTS_PROVIDERS } from '../payments'
import { COMMERCE_PROVIDERS } from '../commerce'
import { WORK_TRAVEL_PROVIDERS } from '../workTravel'
import { SOCIAL_HOME_CRYPTO_PROVIDERS } from '../socialHomeCrypto'
import { uniswap } from '../uniswap'
import { COSMOS_STARKNET_PROVIDERS } from '../cosmosStarknet'
import { FINANCE_EXTRA_PROVIDERS } from '../financeExtras'
import { dataGov } from '../data-gov'
import { browserUse } from '../browser-use'
import { steel } from '../steel'
import { browserless } from '../browserless'
import { anchorBrowser } from '../anchor-browser'
import { firecrawl } from '../firecrawl'
import { apify } from '../apify'
import { brightData } from '../bright-data'
import { tavily } from '../tavily'
import { nominatim } from '../nominatim'
import { wikidata } from '../wikidata'
import { gdelt } from '../gdelt'
import { NEWS_PROVIDERS } from '../news'
import { API_CONNECTOR_PROVIDERS } from '../apiConnectors'
import { overpass } from '../overpass'
import { acled } from '../acled'
import { opensky } from '../opensky'
import { publicApis } from '../public-apis'
import { anthropic } from '../anthropic'
import { openai } from '../openai'
import { gemini } from '../gemini'
import { xai } from '../xai'
import { deepseek } from '../deepseek'
import { kimi } from '../kimi'
import { openrouter } from '../openrouter'
import { higgsfield } from '../higgsfield'

export const PROVIDERS: Record<string, MarketProvider> = {
  oanda,
  fxcm,
  lmax,
  lmax_digital: lmaxDigital,
  alpaca,
  alpha_vantage: alphaVantage,
  binance,
  coinbase,
  kraken,
  bitmex,
  deribit,
  okx,
  bybit,
  kucoin,
  hyperliquid,
  interactive_brokers: interactiveBrokers,
  intrinio,
  iqfeed,
  tradestation,
  rithmic,
  charles_schwab: charlesSchwab,
  tastytrade,
  tradovate,
  topstepx,
  metaapi,
  ctrader,
  tradelocker,
  match_trader: matchTrader,
  dxtrade,
  saxo_bank: saxoBank,
  robinhood,
  massive,
  // Legacy alias: connections stored before the Polygon.io → Massive rebrand
  // carry venue id `polygon_io`; they resolve to the same adapter.
  polygon_io: massive,
  kalshi,
  polymarket,
  jupiter,
  pancakeswap,
  curve_finance: curveFinance,
  predictit,
  dome,
  ccxt,
  trading_economics: tradingEconomics,
  finnhub,
  twelve_data: twelveData,
  eodhd,
  databento,
  clickhouse,
  postgres,
  mysql,
  mongodb,
  snowflake,
  bigquery,
  google_sheets: googleSheets,
  google_calendar: googleCalendar,
  gmail,
  google_docs: googleDocs,
  google_slides: googleSlides,
  google_tasks: googleTasks,
  google_contacts: googleContacts,
  youtube_studio: youtubeStudio,
  google_analytics: googleAnalytics,
  google_search_console: googleSearchConsole,
  whatsapp,
  qdrant,
  weaviate,
  pinecone,
  milvus,
  telegram,
  twitter: x,
  youtube,
  discord,
  spotify,
  reddit,
  hackernews,
  bluesky,
  mastodon,
  lemmy,
  devto,
  strava,
  browserbase,
  custom_api: customApi,
  metamask,
  phantom,
  coinbase_wallet: coinbaseWallet,
  trust_wallet: trustWallet,
  ledger,
  ...WATCH_WALLET_PROVIDERS,
  open_meteo: openMeteo,
  frankfurter,
  world_bank: worldBank,
  usgs_earthquake: usgsEarthquake,
  wikipedia,
  nager_date: nagerDate,
  fred,
  nasa,
  openaq,
  guardian,
  ...MONITORING_PROVIDERS,
  tradier,
  etoro,
  ...PRODUCTIVITY_PROVIDERS,
  ...WAREHOUSE_PROVIDERS,
  ...PAYMENTS_PROVIDERS,
  ...COMMERCE_PROVIDERS,
  ...WORK_TRAVEL_PROVIDERS,
  ...SOCIAL_HOME_CRYPTO_PROVIDERS,
  uniswap,
  ...COSMOS_STARKNET_PROVIDERS,
  ...FINANCE_EXTRA_PROVIDERS,
  data_gov: dataGov,
  public_apis: publicApis,
  browser_use: browserUse,
  steel,
  browserless,
  anchor_browser: anchorBrowser,
  firecrawl,
  apify,
  bright_data: brightData,
  tavily,
  nominatim,
  wikidata,
  gdelt,
  ...NEWS_PROVIDERS,
  overpass,
  acled,
  opensky,
  // The official REST APIs of api_connectors.json, one venue each (see ../apiConnectors).
  ...API_CONNECTOR_PROVIDERS,
  // AI tab (kind: 'ai'): model credentials, never shown to the widget builder.
  anthropic,
  openai,
  gemini,
  xai,
  deepseek,
  kimi,
  openrouter,
  higgsfield
}
export const PROVIDER_LIST: MarketProvider[] = [
  oanda,
  fxcm,
  lmax,
  lmaxDigital,
  alpaca,
  alphaVantage,
  binance,
  coinbase,
  kraken,
  bitmex,
  deribit,
  okx,
  bybit,
  kucoin,
  hyperliquid,
  interactiveBrokers,
  intrinio,
  iqfeed,
  tradestation,
  rithmic,
  charlesSchwab,
  tastytrade,
  tradovate,
  topstepx,
  metaapi,
  ctrader,
  tradelocker,
  matchTrader,
  dxtrade,
  saxoBank,
  robinhood,
  massive,
  kalshi,
  polymarket,
  jupiter,
  pancakeswap,
  curveFinance,
  predictit,
  dome,
  ccxt,
  tradingEconomics,
  finnhub,
  twelveData,
  eodhd,
  databento,
  clickhouse,
  postgres,
  mysql,
  mongodb,
  snowflake,
  bigquery,
  googleSheets,
  googleCalendar,
  gmail,
  googleDocs,
  googleSlides,
  googleTasks,
  googleContacts,
  youtubeStudio,
  googleAnalytics,
  googleSearchConsole,
  whatsapp,
  qdrant,
  weaviate,
  pinecone,
  milvus,
  telegram,
  x,
  youtube,
  discord,
  spotify,
  reddit,
  hackernews,
  bluesky,
  mastodon,
  lemmy,
  devto,
  strava,
  browserbase,
  customApi,
  metamask,
  phantom,
  coinbaseWallet,
  trustWallet,
  ledger,
  ...Object.values(WATCH_WALLET_PROVIDERS),
  openMeteo,
  frankfurter,
  worldBank,
  usgsEarthquake,
  wikipedia,
  nagerDate,
  fred,
  nasa,
  openaq,
  guardian,
  ...Object.values(MONITORING_PROVIDERS),
  tradier,
  etoro,
  ...Object.values(PRODUCTIVITY_PROVIDERS),
  ...Object.values(WAREHOUSE_PROVIDERS),
  ...Object.values(PAYMENTS_PROVIDERS),
  ...Object.values(COMMERCE_PROVIDERS),
  ...Object.values(WORK_TRAVEL_PROVIDERS),
  ...Object.values(SOCIAL_HOME_CRYPTO_PROVIDERS),
  uniswap,
  ...Object.values(COSMOS_STARKNET_PROVIDERS),
  ...Object.values(FINANCE_EXTRA_PROVIDERS),
  dataGov,
  publicApis,
  browserUse,
  steel,
  browserless,
  anchorBrowser,
  firecrawl,
  apify,
  brightData,
  tavily,
  nominatim,
  wikidata,
  gdelt,
  ...Object.values(NEWS_PROVIDERS),
  ...Object.values(API_CONNECTOR_PROVIDERS),
  overpass,
  acled,
  opensky,
  anthropic,
  openai,
  gemini,
  xai,
  deepseek,
  kimi,
  openrouter,
  higgsfield
]

/**
 * Resolve which provider a data request targets when none is specified.
 *
 * THE BUG THIS REPLACES. This was a two-branch underscore heuristic — underscore means OANDA,
 * everything else means Binance — written when the registry held two venues and never
 * generalized as it grew to 29. So `ctx.data.history({ symbol: 'AAPL' })`, `'SPY'`, `'XAUUSD'`
 * and `'EURUSD'` all went to BINANCE regardless of what the user had actually connected
 * (Alpaca, Polygon, Intrinio, TradeStation, IB, OANDA…), and Binance answered
 * `Market data error 400 for AAPL`. The prompt does tell the model to pass `provider`
 * explicitly, but the field is optional in the type and nothing enforced it — so any omission
 * produced a confidently wrong venue and an error that blamed the symbol.
 *
 * Now: prefer a CONNECTED venue whose spec plausibly covers the symbol, and fall back to
 * shape only among venues that are actually reachable. `connected` is injected (the registry
 * is Nuxt-free and must not import the connections composable).
 */
export function defaultProviderFor(symbol: string, connected?: (venueId: string) => boolean): string {
  const sym = (symbol || '').trim()
  const reachable = (venueId: string) => {
    if (!connected) return true
    try {
      return connected(venueId)
    } catch {
      return true
    }
  }

  // 1. A venue that lists this exact symbol as an example is the strongest signal.
  const exact = sym.toUpperCase()
  for (const [venueId, provider] of Object.entries(PROVIDERS)) {
    const examples = provider?.spec?.symbolExamples ?? []
    if (examples.some((e) => e.toUpperCase() === exact) && reachable(venueId)) return venueId
  }

  // 2. Shape, but only among reachable venues. Underscored instruments (EUR_USD) are the
  //    OANDA convention; a plain pair is the crypto-exchange convention.
  const shapePreference = /_/.test(sym) ? ['oanda', 'fxcm', 'lmax'] : ['binance', 'coinbase', 'kraken']
  for (const venueId of shapePreference) {
    if (reachable(venueId)) return venueId
  }

  // 3. Nothing matched — name the first reachable venue that actually addresses market
  //    symbols, rather than inventing one, so the resulting error says "not connected"
  //    instead of "invalid symbol on Binance". `spec.symbolExamples` is what marks a venue as
  //    symbol-addressable (db / vector / social venues have no such spec).
  for (const [venueId, provider] of Object.entries(PROVIDERS)) {
    if (provider?.spec?.symbolExamples?.length && reachable(venueId)) return venueId
  }
  // Absolute fallback keeps the old behaviour for callers that pass no `connected` probe.
  return /_/.test(sym) ? 'oanda' : 'binance'
}
