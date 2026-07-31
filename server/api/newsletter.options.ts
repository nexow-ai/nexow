// CORS preflight for POST /api/newsletter from the marketing site.

import { applyMarketingCors, isMarketingAllowedOrigin } from '../utils/marketingCors'

export default defineEventHandler((event) => {
  applyMarketingCors(event)

  const origin = getRequestHeader(event, 'origin')
  if (!isMarketingAllowedOrigin(origin)) {
    throw createError({ statusCode: 403, statusMessage: 'Origin not allowed' })
  }

  setResponseStatus(event, 204)
  return null
})
