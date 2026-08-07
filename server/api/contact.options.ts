// CORS preflight for POST /api/contact from the marketing site.
//
// The contact form sends Content-Type: application/json, which is not a
// CORS-simple header, so the browser always preflights this route.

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
