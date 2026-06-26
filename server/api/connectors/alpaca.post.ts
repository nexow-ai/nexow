// Alpaca REST proxy. The browser cannot call Alpaca directly (no CORS headers for
// our origin), so the client forwards requests here with the user's own key id +
// secret. The credentials transit this route but are never persisted server-side.
//
// Alpaca splits across hosts: the Trading API has separate paper/live hosts, while
// the Market Data API is one host for both. The client says which it wants via
// `service`; for trading we also pick paper vs live off `environment`.

interface AlpacaProxyBody {
  apiKey?: string
  apiSecret?: string
  environment?: 'practice' | 'live'
  service?: 'trading' | 'data'
  path?: string
  query?: Record<string, string | number>
  method?: string
  body?: unknown
}

const ALLOWED_METHODS = ['GET', 'POST', 'DELETE', 'PATCH']

const DATA_BASE = 'https://data.alpaca.markets'
const TRADING_BASE: Record<string, string> = {
  practice: 'https://paper-api.alpaca.markets',
  live: 'https://api.alpaca.markets'
}

export default defineEventHandler(async (event) => {
  const body = await readBody<AlpacaProxyBody>(event)
  const apiKey = body?.apiKey?.trim()
  const apiSecret = body?.apiSecret?.trim()
  const path = body?.path ?? ''
  const environment = body?.environment === 'live' ? 'live' : 'practice'
  const service = body?.service === 'data' ? 'data' : 'trading'
  const method = (body?.method ?? 'GET').toUpperCase()

  if (!apiKey || !apiSecret) throw createError({ statusCode: 400, statusMessage: 'Missing Alpaca API key or secret' })
  if (!ALLOWED_METHODS.includes(method)) {
    throw createError({ statusCode: 400, statusMessage: `Unsupported method ${method}` })
  }
  if (!(path.startsWith('/v2/') || path.startsWith('/v1beta3/')) || path.includes('..')) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid Alpaca path' })
  }

  const base = service === 'data' ? DATA_BASE : TRADING_BASE[environment]!
  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(body?.query ?? {})) qs.set(k, String(v))
  const url = `${base}${path}${qs.toString() ? `?${qs}` : ''}`

  try {
    return await $fetch(url, {
      method: method as 'GET' | 'POST' | 'DELETE' | 'PATCH',
      headers: {
        'APCA-API-KEY-ID': apiKey,
        'APCA-API-SECRET-KEY': apiSecret,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: method === 'GET' ? undefined : (body?.body ?? {})
    })
  } catch (err: unknown) {
    const e = err as { statusCode?: number; status?: number; data?: { message?: string }; message?: string }
    const statusCode = e.statusCode || e.status || 502
    const statusMessage = e.data?.message || e.message || 'Alpaca request failed'
    throw createError({ statusCode, statusMessage })
  }
})
