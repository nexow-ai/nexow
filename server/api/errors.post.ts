// Anonymous error reports — sent with sendBeacon a few seconds after an uncaught error, or when the
// tab is hidden. See server/utils/errorSample.ts for exactly what a report may carry (and what it
// may not) and docs/performance-telemetry.md ("Error reports") for the user-facing description.
//
// Unauthenticated on purpose, like POST /api/rum: a report carries no identity, so there is nothing
// to authenticate, and requiring a session would tie it to an account. The shared guard middleware
// applies the per-IP rate limit and an 8 KB body cap (scope 'errors'). This route never reads the
// caller's address, and logs only the build string on a storage failure, never the payload.
// Operators can switch collection off with NEXOW_ERRORS=0; the route then answers 204 and stores
// nothing (and the server stops recording its own 5xx errors too), so a client needs no change.

import { errorRows, parseErrorReport } from '../utils/errorSample'
import { storeErrorEvents } from '../utils/errorStore'
import { readBoolEnvDefault } from '../utils/runtimeEnv'

export default defineEventHandler(async (event) => {
  setResponseStatus(event, 204)
  if (!readBoolEnvDefault(event, 'NEXOW_ERRORS', true)) return null

  // `sendBeacon(url, string)` labels its body text/plain, which the body parser hands back as a
  // string; the app sends a JSON blob, but a report is JSON whatever it was labelled.
  let body: unknown = await readBody(event).catch(() => null)
  if (typeof body === 'string') {
    try { body = JSON.parse(body) } catch { body = null }
  }
  const parsed = parseErrorReport(body)
  if (!parsed.ok) throw createError({ statusCode: 400, statusMessage: 'Invalid error report' })

  await storeErrorEvents(errorRows(parsed.value), parsed.value.build)
  return null
})
