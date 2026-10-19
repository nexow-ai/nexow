// Alpha Vantage REST proxy. The API key transits this route as a query
// parameter but is never persisted server-side. All Alpha Vantage endpoints
// live behind a single URL (https://www.alphavantage.co/query) distinguished
// by the `function` parameter; this proxy validates the function name against
// an allow-list to prevent misuse.

interface AlphaVantageProxyBody {
  apiKey?: string
  function?: string
  params?: Record<string, string | number>
}

const BASE_URL = 'https://www.alphavantage.co/query'

const ALLOWED_FUNCTIONS = new Set([
  // Time Series
  'TIME_SERIES_INTRADAY', 'TIME_SERIES_DAILY', 'TIME_SERIES_DAILY_ADJUSTED',
  'TIME_SERIES_WEEKLY', 'TIME_SERIES_WEEKLY_ADJUSTED',
  'TIME_SERIES_MONTHLY', 'TIME_SERIES_MONTHLY_ADJUSTED',
  'GLOBAL_QUOTE', 'SYMBOL_SEARCH', 'MARKET_STATUS',
  // Forex
  'CURRENCY_EXCHANGE_RATE', 'FX_INTRADAY', 'FX_DAILY', 'FX_WEEKLY', 'FX_MONTHLY',
  // Crypto
  'CRYPTO_INTRADAY', 'DIGITAL_CURRENCY_DAILY', 'DIGITAL_CURRENCY_WEEKLY', 'DIGITAL_CURRENCY_MONTHLY',
  // Commodities
  'WTI', 'BRENT', 'NATURAL_GAS', 'COPPER', 'ALUMINUM', 'WHEAT', 'CORN',
  'COTTON', 'SUGAR', 'COFFEE', 'ALL_COMMODITIES',
  // Economic Indicators
  'REAL_GDP', 'REAL_GDP_PER_CAPITA', 'TREASURY_YIELD', 'FEDERAL_FUNDS_RATE',
  'CPI', 'INFLATION', 'RETAIL_SALES', 'DURABLES', 'UNEMPLOYMENT', 'NONFARM_PAYROLL',
  // Fundamentals
  'OVERVIEW', 'ETF_PROFILE', 'INCOME_STATEMENT', 'BALANCE_SHEET', 'CASH_FLOW',
  'EARNINGS', 'DIVIDENDS', 'SPLITS', 'SHARES_OUTSTANDING',
  'LISTING_STATUS', 'EARNINGS_CALENDAR', 'IPO_CALENDAR',
  // Alpha Intelligence
  'NEWS_SENTIMENT', 'TOP_GAINERS_LOSERS', 'INSIDER_TRANSACTIONS',
  'ANALYTICS_FIXED_WINDOW', 'ANALYTICS_SLIDING_WINDOW',
  // Technical Indicators
  'SMA', 'EMA', 'WMA', 'DEMA', 'TEMA', 'TRIMA', 'KAMA', 'MAMA', 'VWAP', 'T3',
  'MACD', 'MACDEXT', 'STOCH', 'STOCHF', 'RSI', 'STOCHRSI', 'WILLR',
  'ADX', 'ADXR', 'APO', 'PPO', 'MOM', 'BOP', 'CCI', 'CMO', 'ROC', 'ROCR',
  'AROON', 'AROONOSC', 'MFI', 'TRIX', 'ULTOSC', 'DX',
  'MINUS_DI', 'PLUS_DI', 'MINUS_DM', 'PLUS_DM',
  'BBANDS', 'MIDPOINT', 'MIDPRICE', 'SAR', 'TRANGE', 'ATR', 'NATR',
  'AD', 'ADOSC', 'OBV',
  'HT_TRENDLINE', 'HT_SINE', 'HT_TRENDMODE', 'HT_DCPERIOD', 'HT_DCPHASE', 'HT_PHASOR',
  // Index Data
  'DJIA', 'SPX', 'IXIC', 'NDX', 'VIX', 'RUT',
  // Options
  'REALTIME_OPTIONS', 'HISTORICAL_OPTIONS'
])

export default defineEventHandler(async (event) => {
  const body = await readBody<AlphaVantageProxyBody>(event)
  const apiKey = body?.apiKey?.trim()
  const fn = body?.function?.trim().toUpperCase()

  if (!apiKey) throw createError({ statusCode: 400, statusMessage: 'Missing Alpha Vantage API key' })
  if (!fn) throw createError({ statusCode: 400, statusMessage: 'Missing function parameter' })
  if (!ALLOWED_FUNCTIONS.has(fn)) {
    throw createError({ statusCode: 400, statusMessage: `Unsupported Alpha Vantage function: ${fn}` })
  }

  const qs = new URLSearchParams()
  qs.set('function', fn)
  qs.set('apikey', apiKey)
  for (const [k, v] of Object.entries(body?.params ?? {})) {
    if (k !== 'function' && k !== 'apikey') qs.set(k, String(v))
  }

  const url = `${BASE_URL}?${qs}`

  try {
    return await $fetch<unknown>(url, {
      method: 'GET',
      headers: { 'User-Agent': 'Nexow/1.0' }
    })
  } catch (err: unknown) {
    const e = err as { statusCode?: number; status?: number; data?: unknown; message?: string }
    const statusCode = e.statusCode || e.status || 502
    const statusMessage = e.message || 'Alpha Vantage request failed'
    throw createError({ statusCode, statusMessage })
  }
})
