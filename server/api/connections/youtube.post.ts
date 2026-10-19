// YouTube Data API v3 proxy. The API key transits this route in the request body
// but is never persisted server-side. YouTube keys every endpoint with the `key`
// query parameter; this proxy validates the requested path against an allow-list
// of prefixes so only the read-only endpoints the adapter uses are reachable, then
// appends the key to the query string (there is no auth header).

import { proxyErrorResponse } from '../../utils/proxyError'

interface YouTubeProxyBody {
  apiKey?: string
  path?: string
  params?: Record<string, string | number | boolean>
}

const BASE_URL = 'https://www.googleapis.com/youtube/v3'

// Only the read-only Data API endpoints the adapter uses: search (feed), videos
// (validation + most-popular), channels, and playlistItems (channel uploads).
const ALLOWED_PREFIXES = ['/search', '/videos', '/channels', '/playlistItems']

export default defineEventHandler(async (event) => {
  const body = await readBody<YouTubeProxyBody>(event)
  const apiKey = body?.apiKey?.trim()
  const path = body?.path ?? ''

  if (!apiKey) throw createError({ statusCode: 400, statusMessage: 'Missing YouTube API key' })
  if (!ALLOWED_PREFIXES.some((p) => path.startsWith(p)) || path.includes('..')) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid YouTube path' })
  }

  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(body?.params ?? {})) {
    if (k !== 'key') qs.set(k, String(v))
  }
  qs.set('key', apiKey)

  const url = `${BASE_URL}${path}?${qs}`

  try {
    return await $fetch<unknown>(url, {
      method: 'GET',
      headers: { 'User-Agent': 'Nexow/1.0', Accept: 'application/json' }
    })
  } catch (err: unknown) {
    throw createError(proxyErrorResponse(err, 'YouTube'))
  }
})
