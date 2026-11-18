import { googleStatus, requireGoogleUser } from '../../utils/googleOAuth'

// What the connect form shows: linked email and which Fast Connectors are usable.
export default defineEventHandler(async (event) => {
  setHeader(event, 'cache-control', 'private, no-store')
  return googleStatus(event, await requireGoogleUser(event))
})
