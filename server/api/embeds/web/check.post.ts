import { createError, defineEventHandler, getRequestHeader, readBody, setResponseHeader, type H3Event } from 'h3'
import { checkWebEmbed } from '../../../utils/webEmbeds'

interface Body {
  url?: string
}

function requestOrigin(event: H3Event): string {
  const origin = getRequestHeader(event, 'origin')
  if (origin) return origin
  const host = getRequestHeader(event, 'x-forwarded-host') || getRequestHeader(event, 'host') || 'localhost'
  const proto = getRequestHeader(event, 'x-forwarded-proto') || (host.startsWith('localhost') ? 'http' : 'https')
  return `${proto}://${host}`
}

export default defineEventHandler(async (event) => {
  const body = await readBody<Body>(event)
  setResponseHeader(event, 'cache-control', 'no-store')
  try {
    return await checkWebEmbed(body?.url, requestOrigin(event))
  } catch (err) {
    throw createError({
      statusCode: 400,
      statusMessage: err instanceof Error ? err.message : 'Invalid web embed URL'
    })
  }
})
