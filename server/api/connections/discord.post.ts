// Discord REST proxy. The bot token transits this route in the request body but is
// never persisted server-side. It is sent upstream as an `Authorization: Bot <token>`
// header, never exposed to the browser-run widget. Only the read-only paths the
// adapter uses are reachable (an allow-list of path prefixes), so the proxy can't be
// turned into a send-message relay. Params ride as the query string.

import { proxyErrorResponse } from '../../utils/proxyError'

interface DiscordProxyBody {
  apiKey?: string
  path?: string
  params?: Record<string, string | number | boolean>
}

const BASE_URL = 'https://discord.com/api/v10'

// Read-only endpoints the adapter uses: the bot identity (validate) and reading a
// channel's messages. Deliberately excludes every mutating (POST/DELETE) route.
const ALLOWED_PREFIXES = ['/users/@me', '/channels/']

export default defineEventHandler(async (event) => {
  const body = await readBody<DiscordProxyBody>(event)
  const apiKey = body?.apiKey?.trim()
  const path = body?.path ?? ''

  if (!apiKey) throw createError({ statusCode: 400, statusMessage: 'Missing Discord bot token' })
  if (!ALLOWED_PREFIXES.some((p) => path.startsWith(p)) || path.includes('..')) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid Discord path' })
  }

  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(body?.params ?? {})) qs.set(k, String(v))

  const url = `${BASE_URL}${path}${qs.toString() ? `?${qs}` : ''}`

  try {
    return await $fetch<unknown>(url, {
      method: 'GET',
      headers: {
        Authorization: `Bot ${apiKey}`,
        'User-Agent': 'Nexow/1.0 (https://nexow.ai, 1.0)',
        Accept: 'application/json'
      }
    })
  } catch (err: unknown) {
    throw createError(proxyErrorResponse(err, 'Discord'))
  }
})
