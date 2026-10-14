// Anonymous performance samples — one POST per app session, sent with sendBeacon when the tab
// is hidden. See server/utils/rumSample.ts for exactly what a sample may carry (and what it
// may not) and docs/performance-telemetry.md for the user-facing description and the switch.
//
// Unauthenticated on purpose: the sample carries no identity, so there is nothing to
// authenticate, and requiring a session would tie it to an account. The shared guard
// middleware applies the per-IP rate limit and a 2 KB body cap (scope 'rum'). This route never
// reads the caller's address, and logs only the build string on a storage failure, never the
// payload. Operators can switch collection off with NEXOW_RUM=0; the route then answers 204
// and stores nothing, so a client needs no change to stop.

import { parseRumSample, rumRow } from '../utils/rumSample'
import { readBoolEnvDefault } from '../utils/runtimeEnv'
import { serviceRoleClient } from '../utils/supabaseService'

export default defineEventHandler(async (event) => {
  setResponseStatus(event, 204)
  if (!readBoolEnvDefault(event, 'NEXOW_RUM', true)) return null

  // `sendBeacon(url, string)` labels its body text/plain, which the body parser hands back as a
  // string; the app sends a JSON blob, but a sample is JSON whatever it was labelled.
  let body: unknown = await readBody(event).catch(() => null)
  if (typeof body === 'string') {
    try { body = JSON.parse(body) } catch { body = null }
  }
  const parsed = parseRumSample(body)
  if (!parsed.ok) throw createError({ statusCode: 400, statusMessage: 'Invalid performance sample' })

  try {
    const { error } = await serviceRoleClient().from('perf_samples').insert(rumRow(parsed.value))
    if (error) console.warn('[rum] could not store a sample', { build: parsed.value.build, code: error.code })
  } catch (err) {
    // Telemetry must never turn into an error surface: the client has already gone.
    console.warn('[rum] could not store a sample', { build: parsed.value.build, error: (err as Error).name })
  }
  return null
})
