// Kraken (spot) REST proxy. Kraken serves no `Access-Control-Allow-Origin` for our
// origin, so even keyless PUBLIC market data (OHLC) can't be read browser-direct —
// it routes here as an unsigned GET. SIGNED endpoints (balance, positions, orders)
// additionally need an HMAC-SHA512 `API-Sign` over the request body using the
// secret key; the client forwards those with its own key + secret, which transit
// this route but are never persisted server-side. See server/utils/kraken.ts for
// the host + signer.
//
// Kraken always answers HTTP 200 and reports failures in an `error` array, so we
// unwrap to `result` and turn a non-empty `error` into a thrown createError — every
// caller then gets a rejected promise on failure, like the other connector proxies.

import { KRAKEN_BASE_URL, krakenNonce, krakenSign } from '../../utils/kraken'

interface KrakenProxyBody {
  apiKey?: string
  secret?: string
  path?: string
  query?: Record<string, string | number>
  method?: string
  /** Sign + send credentials. Default true; set false for public endpoints. */
  signed?: boolean
}

interface KrakenResponse {
  error?: string[]
  result?: unknown
}

export default defineEventHandler(async (event) => {
  const body = await readBody<KrakenProxyBody>(event)
  const apiKey = body?.apiKey?.trim()
  const secret = body?.secret?.trim()
  const path = body?.path ?? ''
  const signed = body?.signed !== false

  // Private endpoints sign + need creds; public ones are read unsigned. Anything
  // outside these namespaces (or a traversal attempt) is rejected before we call
  // upstream.
  const isPrivate = path.startsWith('/0/private/')
  const isPublic = path.startsWith('/0/public/')
  if (!isPublic && !isPrivate) throw createError({ statusCode: 400, statusMessage: 'Invalid Kraken path' })
  if (path.includes('..')) throw createError({ statusCode: 400, statusMessage: 'Invalid Kraken path' })
  if (signed) {
    if (!isPrivate) throw createError({ statusCode: 400, statusMessage: 'Signed Kraken calls must target /0/private/' })
    if (!apiKey) throw createError({ statusCode: 400, statusMessage: 'Missing Kraken API key' })
    if (!secret) throw createError({ statusCode: 400, statusMessage: 'Missing Kraken secret key' })
  }

  const params = new URLSearchParams()
  for (const [k, v] of Object.entries(body?.query ?? {})) params.set(k, String(v))

  let res: KrakenResponse
  try {
    if (signed) {
      // The signature binds to the exact body we POST (nonce included), so sign the
      // serialized form and send that same string.
      const nonce = krakenNonce()
      params.set('nonce', nonce)
      const postData = params.toString()
      const sign = krakenSign(path, postData, nonce, secret!)
      res = await $fetch<KrakenResponse>(`${KRAKEN_BASE_URL}${path}`, {
        method: 'POST',
        headers: {
          'API-Key': apiKey!,
          'API-Sign': sign,
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: postData
      })
    } else {
      const qs = params.toString()
      res = await $fetch<KrakenResponse>(`${KRAKEN_BASE_URL}${path}${qs ? `?${qs}` : ''}`)
    }
  } catch (err: unknown) {
    const e = err as { statusCode?: number; status?: number; message?: string }
    throw createError({ statusCode: e.statusCode || e.status || 502, statusMessage: e.message || 'Kraken request failed' })
  }

  if (res?.error?.length) {
    // Kraken errors look like 'EAPI:Invalid key' / 'EGeneral:Invalid arguments'.
    throw createError({ statusCode: 400, statusMessage: res.error.join('; ') })
  }
  return res?.result ?? {}
})
