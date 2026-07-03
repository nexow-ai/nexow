// Email-existence check for the "email-first" sign-in flow.
//
// The client asks for an email, then branches: known email → password login,
// unknown → create account. Supabase has no public "does this email exist"
// endpoint (enumeration protection), so we use the service-role client to call
// the narrow SECURITY DEFINER function public.email_lookup, which returns only
// { exists, providers } — never row data. The service key never reaches the
// browser, so this route is the only caller.
//
// Unauthenticated by design (it precedes sign-in). The shared guard middleware
// applies the per-IP rate limit + body cap (scope: 'auth', see
// server/utils/requestGuards.ts) to blunt enumeration.

import { serverSupabaseServiceRole } from '#supabase/server'

interface ExistsBody {
  email?: string
}

// Deliberately loose: just enough to reject obvious junk before the DB call.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export default defineEventHandler(async (event) => {
  const body = await readBody<ExistsBody>(event)
  const email = (body?.email ?? '').trim().toLowerCase()

  if (!email || email.length > 254 || !EMAIL_RE.test(email)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid email' })
  }

  const client = serverSupabaseServiceRole(event)
  const { data, error } = await client.rpc('email_lookup', { p_email: email })

  if (error) {
    // Don't leak the DB error to the client; log server-side and 500.
    console.error('[nexow] email_lookup failed', error)
    throw createError({ statusCode: 500, statusMessage: 'Lookup failed' })
  }

  // rpc returns a set (one row). Normalize to a stable shape.
  const row = Array.isArray(data) ? data[0] : data
  const exists = !!row?.exists
  const providers: string[] = Array.isArray(row?.providers) ? row.providers : []

  return { exists, providers }
})
