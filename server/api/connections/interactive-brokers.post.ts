// Interactive Brokers Client Portal Web API proxy. Unlike OANDA/Alpaca (remote
// hosts the browser can't reach for CORS reasons), IB's gateway runs on the
// USER'S OWN machine at https://localhost:5000/v1/api. The browser can't call it
// directly either: it serves a self-signed cert and sends no CORS headers. So the
// client forwards requests here and this route reaches the loopback gateway
// server-side — which works when Nexow is self-hosted alongside the gateway.
//
// The brokerage session lives in the gateway (the user logs in through its web
// UI); there is no API key in transit. We only relay path/method/query/body and
// return the gateway's JSON verbatim, so every caller stays unchanged. TLS
// verification is disabled (self-signed localhost cert) and the base URL is
// restricted to loopback hosts — see server/utils/interactiveBrokers.ts.

import { fetch as undiciFetch } from 'undici'
import { ibGatewayAgent, normalizeGatewayBase } from '../../utils/interactiveBrokers'

interface IbProxyBody {
  /** The Client Portal Gateway base URL, e.g. https://localhost:5000/v1/api. */
  baseUrl?: string
  path?: string
  query?: Record<string, string | number | boolean>
  method?: string
  body?: unknown
}

const ALLOWED_METHODS = ['GET', 'POST', 'PUT', 'DELETE']
type IbGatewayFetchInit = NonNullable<Parameters<typeof undiciFetch>[1]> & { dispatcher: typeof ibGatewayAgent }

export default defineEventHandler(async (event) => {
  const body = await readBody<IbProxyBody>(event)
  const path = body?.path ?? ''
  const method = (body?.method ?? 'GET').toUpperCase()

  let base: string
  try {
    base = normalizeGatewayBase(body?.baseUrl)
  } catch (err) {
    throw createError({ statusCode: 400, statusMessage: err instanceof Error ? err.message : 'Invalid IB gateway URL' })
  }
  if (!ALLOWED_METHODS.includes(method)) {
    throw createError({ statusCode: 400, statusMessage: `Unsupported method ${method}` })
  }
  if (!path.startsWith('/') || path.includes('..')) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid IB gateway path' })
  }

  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(body?.query ?? {})) qs.set(k, String(v))
  const url = `${base}${path}${qs.toString() ? `?${qs}` : ''}`

  const headers: Record<string, string> = { Accept: 'application/json', 'User-Agent': 'nexow' }
  if (method !== 'GET') headers['Content-Type'] = 'application/json'

  let res: Awaited<ReturnType<typeof undiciFetch>>
  try {
    const init = {
      method,
      headers,
      body: method === 'GET' ? undefined : JSON.stringify(body?.body ?? {}),
      dispatcher: ibGatewayAgent
    } as IbGatewayFetchInit
    res = await undiciFetch(url, init)
  } catch (err: unknown) {
    // The gateway isn't running / not reachable — the single most common failure.
    const code = (err as { cause?: { code?: string }; code?: string })?.cause?.code ?? (err as { code?: string })?.code
    const hint =
      code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'UND_ERR_SOCKET'
        ? 'Could not reach the IB Client Portal Gateway — start it and log in, then try again.'
        : err instanceof Error
          ? err.message
          : 'IB gateway request failed'
    throw createError({ statusCode: 502, statusMessage: hint })
  }

  const text = await res.text()
  let data: unknown = null
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      data = text // gateway occasionally returns a bare string (e.g. an error line)
    }
  }

  if (!res.ok) {
    const d = data as { error?: string; message?: string } | string | null
    const msg =
      typeof d === 'string'
        ? d
        : (d?.error ?? d?.message ?? `IB gateway error ${res.status}`)
    throw createError({ statusCode: res.status, statusMessage: msg })
  }

  return data
})
