// Email-confirmation status for the post-signup waiting room.
//
// After sign-up the browser has no session yet, so the "check your email" step
// polls this route to notice the confirmation link being clicked (possibly on
// another device) and sign the user straight in. Uses the service-role client to
// call the narrow SECURITY DEFINER function public.email_confirmed, which
// returns a single boolean — never row data (see 0076_email_confirmed.sql).
//
// Unauthenticated by design (it precedes sign-in). The shared guard middleware
// applies the per-IP rate limit + body cap (scope: 'auth').

import { serverSupabaseServiceRole } from '#supabase/server'

interface ConfirmedBody {
  email?: string
}

// Deliberately loose: just enough to reject obvious junk before the DB call.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export default defineEventHandler(async (event) => {
  const body = await readBody<ConfirmedBody>(event)
  const email = (body?.email ?? '').trim().toLowerCase()

  if (!email || email.length > 254 || !EMAIL_RE.test(email)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid email' })
  }

  const client = serverSupabaseServiceRole(event)
  const { data, error } = await client.rpc('email_confirmed', { p_email: email })

  if (error) {
    // Don't leak the DB error to the client; log server-side and 500.
    console.error('[nexow] email_confirmed failed', error)
    throw createError({ statusCode: 500, statusMessage: 'Lookup failed' })
  }

  return { confirmed: !!data }
})
