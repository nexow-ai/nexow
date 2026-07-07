// Username-availability check for the sign-up "claim your @handle" step.
//
// Profiles are world-readable, but SELECT is granted only to `authenticated`, and
// at sign-up time the visitor is still anonymous — so the browser can't query the
// table to see whether a handle is free. We mirror the email-existence pattern: a
// narrow SECURITY DEFINER function (public.username_available) reached through the
// service-role client, which returns only a boolean — never any row.
//
// Unauthenticated by design (it precedes sign-in). The shared guard middleware
// applies the per-IP rate limit + tiny body cap (scope: 'auth', see
// server/utils/requestGuards.ts), same as server/api/auth/exists.post.ts.

import { serverSupabaseServiceRole } from '#supabase/server'

interface UsernameBody {
  username?: string
}

// Keep in step with useUsername.ts + the profiles_username_format DB constraint.
const USERNAME_RE = /^[a-z0-9_]{3,24}$/

export default defineEventHandler(async (event) => {
  const body = await readBody<UsernameBody>(event)
  const username = (body?.username ?? '').trim().toLowerCase()

  // Malformed handles can never be available; short-circuit before the DB call.
  if (!USERNAME_RE.test(username)) {
    return { available: false, valid: false }
  }

  const client = serverSupabaseServiceRole(event)
  const { data, error } = await client.rpc('username_available', { p_username: username })

  if (error) {
    // Don't leak the DB error to the client; log server-side and 500.
    console.error('[nexow] username_available failed', error)
    throw createError({ statusCode: 500, statusMessage: 'Lookup failed' })
  }

  return { available: !!data, valid: true }
})
