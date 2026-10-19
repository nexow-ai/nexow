// Telegram Bot API proxy. The bot token transits this route in the request body
// but is never persisted server-side. Only the read-only methods the adapter uses
// are reachable (an allow-list), so the proxy can't be turned into a send-message
// relay. The token goes in the URL path (`/bot<token>/<method>`) as the Bot API
// requires; params ride as the query string.

import { proxyErrorResponse } from '../../utils/proxyError'

interface TelegramProxyBody {
  apiKey?: string
  method?: string
  params?: Record<string, string | number | boolean>
}

const BASE_URL = 'https://api.telegram.org'

// Read-only methods the adapter uses: bot identity (validate) + reading updates
// and chat info. Deliberately excludes sendMessage and every mutating method.
const ALLOWED_METHODS = new Set(['getMe', 'getUpdates', 'getChat', 'getChatMemberCount'])

export default defineEventHandler(async (event) => {
  const body = await readBody<TelegramProxyBody>(event)
  const apiKey = body?.apiKey?.trim()
  const method = body?.method ?? ''

  if (!apiKey) throw createError({ statusCode: 400, statusMessage: 'Missing Telegram bot token' })
  if (!ALLOWED_METHODS.has(method)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid Telegram method' })
  }

  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(body?.params ?? {})) qs.set(k, String(v))

  const url = `${BASE_URL}/bot${apiKey}/${method}${qs.toString() ? `?${qs}` : ''}`

  try {
    return await $fetch<unknown>(url, {
      method: 'GET',
      headers: { 'User-Agent': 'Nexow/1.0', Accept: 'application/json' }
    })
  } catch (err: unknown) {
    throw createError(proxyErrorResponse(err, 'Telegram'))
  }
})
