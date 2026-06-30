// Coinbase Advanced Trade REST proxy. Coinbase serves no CORS headers for our
// origin, AND every request needs a freshly-minted ES256 JWT signed with the
// user's EC private key — so the client forwards calls here with its own CDP key
// name + private key. Credentials transit this route but are never persisted
// server-side. The JWT is minted here (server/utils/coinbase.ts), keeping the raw
// private key off the wire to anyone but Coinbase. Every endpoint lives under
// /api/v3/brokerage/.

import { COINBASE_BASE_URL, coinbaseJwt } from '../../utils/coinbase'

interface CoinbaseProxyBody {
  apiKey?: string
  apiSecret?: string
  path?: string
  query?: Record<string, string | number>
  method?: string
  body?: unknown
}

const ALLOWED_METHODS = ['GET', 'POST', 'DELETE']

export default defineEventHandler(async (event) => {
  const body = await readBody<CoinbaseProxyBody>(event)
  const apiKey = body?.apiKey?.trim()
  const apiSecret = body?.apiSecret?.trim()
  const path = body?.path ?? ''
  const method = (body?.method ?? 'GET').toUpperCase()

  if (!apiKey || !apiSecret) {
    throw createError({ statusCode: 400, statusMessage: 'Missing Coinbase API key or private key' })
  }
  if (!ALLOWED_METHODS.includes(method)) {
    throw createError({ statusCode: 400, statusMessage: `Unsupported method ${method}` })
  }
  // Everything we call lives under the brokerage namespace; reject anything else
  // (or a traversal attempt) before we sign or call upstream.
  if (!path.startsWith('/api/v3/brokerage/') || path.includes('..')) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid Coinbase path' })
  }

  // The JWT binds to METHOD + host + PATH (never the query string).
  let token: string
  try {
    token = coinbaseJwt(apiKey, apiSecret, method, path)
  } catch {
    throw createError({ statusCode: 400, statusMessage: 'Invalid Coinbase private key' })
  }

  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(body?.query ?? {})) qs.set(k, String(v))
  const url = `${COINBASE_BASE_URL}${path}${qs.toString() ? `?${qs}` : ''}`

  try {
    return await $fetch(url, {
      method: method as 'GET' | 'POST' | 'DELETE',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: method === 'GET' ? undefined : (body?.body ?? {})
    })
  } catch (err: unknown) {
    const e = err as {
      statusCode?: number
      status?: number
      data?: { message?: string; error?: string }
      message?: string
    }
    const statusCode = e.statusCode || e.status || 502
    const statusMessage = e.data?.message || e.data?.error || e.message || 'Coinbase request failed'
    throw createError({ statusCode, statusMessage })
  }
})
