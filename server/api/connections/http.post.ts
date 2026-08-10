// The open-API proxy behind ctx.data.http(): a widget's only route to a public endpoint.
//
// Widget code cannot reach an arbitrary host itself — the sandbox's connect-src allows only
// this app's own origin and the module CDNs, so fetch / XHR / WebSocket / EventSource /
// sendBeacon against anywhere else fail inside the iframe. A request for public data therefore
// goes the same way market data does: the widget asks the host, and the host asks here.
//
// It sits under /api/connections/* on purpose — that path maps to the guard's 'connection'
// scope, so it inherits the existing per-IP rate limit and body cap alongside every other
// venue proxy, rather than needing a bespoke budget.
//
// All of the actual safety (https only, no private/loopback/metadata hosts, no credentials,
// one revalidated redirect, size + time caps, cache + coalescing) lives in ../utils/openHttp,
// which is pure and unit-tested. This handler is only the HTTP shell.

import { OpenHttpError, openHttpFetch } from '../../utils/openHttp'

interface OpenHttpBody {
  url?: unknown
  as?: unknown
  headers?: unknown
  cacheSeconds?: unknown
  method?: unknown
  body?: unknown
  timeoutMs?: unknown
}

export default defineEventHandler(async (event) => {
  const body = await readBody<OpenHttpBody>(event)
  const url = typeof body?.url === 'string' ? body.url.trim() : ''
  if (!url) {
    throw createError({ statusCode: 400, statusMessage: 'A url is required' })
  }
  if (url.length > 2000) {
    throw createError({ statusCode: 414, statusMessage: 'That URL is too long' })
  }

  const headers =
    body?.headers && typeof body.headers === 'object' && !Array.isArray(body.headers)
      ? (body.headers as Record<string, string>)
      : undefined

  // Anything other than an explicit POST is a GET. Deliberately a whitelist, not a
  // pass-through of whatever string arrived: PUT/DELETE/PATCH against someone else's
  // public API is not a widget's business, and openHttpFetch would happily send them.
  const method = typeof body?.method === 'string' && body.method.toUpperCase() === 'POST' ? 'POST' : 'GET'

  try {
    return await openHttpFetch({
      url,
      // 'binary' is what makes a non-text asset reachable at all — a .glb model, a
      // .wasm module, a font, a zip. Everything else stays 'json'.
      as: body?.as === 'text' || body?.as === 'binary' ? body.as : 'json',
      headers,
      cacheSeconds: typeof body?.cacheSeconds === 'number' ? body.cacheSeconds : undefined,
      method,
      body: method === 'POST' ? body?.body : undefined,
      timeoutMs: typeof body?.timeoutMs === 'number' ? body.timeoutMs : undefined
    })
  } catch (err) {
    if (err instanceof OpenHttpError) {
      // Our own refusal (blocked host, timeout, oversized body) — say why, in words a widget
      // author can act on. Upstream non-2xx statuses are NOT errors: openHttpFetch returns
      // them so the widget can render "the API said 404" instead of dying.
      throw createError({ statusCode: err.statusCode, statusMessage: err.message })
    }
    throw createError({ statusCode: 502, statusMessage: 'The request failed' })
  }
})
