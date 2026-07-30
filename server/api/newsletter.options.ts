// CORS preflight for POST /api/newsletter from the marketing site.

import { applyNewsletterCors, isNewsletterAllowedOrigin } from '../utils/newsletterCors'

export default defineEventHandler((event) => {
  applyNewsletterCors(event)

  const origin = getRequestHeader(event, 'origin')
  if (!isNewsletterAllowedOrigin(origin)) {
    throw createError({ statusCode: 403, statusMessage: 'Origin not allowed' })
  }

  setResponseStatus(event, 204)
  return null
})
