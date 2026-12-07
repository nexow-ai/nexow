// Starts Google consent for one Fast Connector: /api/google/connect?service=<GoogleService>[&to=/path]
// Opened in a popup by the connect form; the callback lands on /oauth/google.
import { requireGoogleUser, beginGoogleOAuth, parseService } from '../../utils/googleOAuth'

export default defineEventHandler(async (event) => {
  await requireGoogleUser(event)
  const service = parseService(getQuery(event).service)
  if (!service) throw createError({ statusCode: 400, statusMessage: 'Unknown Google service' })
  return beginGoogleOAuth(event, service)
})
