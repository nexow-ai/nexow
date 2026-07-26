// The open-API proxy behind ctx.data.http(): a widget's only route to a public endpoint.
//
// Widget code cannot reach the network itself — the sandbox sets `connect-src 'none'`, which
// blocks fetch / XHR / WebSocket / EventSource / sendBeacon inside the iframe. That lock
// stays (an AI-authored module must not be able to exfiltrate the account data it was shown),
// so a request for public data goes the same way market data does: the widget asks the host,
// and the host asks here.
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

  try {
    return await openHttpFetch({
      url,
      as: body?.as === 'text' ? 'text' : 'json',
      headers,
      cacheSeconds: typeof body?.cacheSeconds === 'number' ? body.cacheSeconds : undefined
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
