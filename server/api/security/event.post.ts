// Record a security event the BROWSER noticed but the server didn't.
//
// Two-factor enrolment and password changes go straight from the browser to
// GoTrue — there is no server route of ours in the middle to log them, and routing
// a password through our own server just to get a log line would be a worse trade
// than the log line is worth.
//
// So the client reports, and this route CORROBORATES before it writes. Nothing here
// takes the client's word:
//
//   mfa_enabled / mfa_disabled  the admin API is asked how many verified factors
//                               the account has, and the claim is only recorded if
//                               reality agrees.
//   password_changed            GoTrue advances auth.users.updated_at on a password
//                               change, so a claim is only recorded when that
//                               timestamp is within the last couple of minutes.
//
// The worst an attacker can do by replaying this is write a TRUE statement into
// their own log. That is the bar a self-reported security event has to clear.

import { serverSupabaseUser } from '#supabase/server'
import { authUserId } from '../../utils/authUserId'
import { serviceRoleClient } from '../../utils/supabaseService'
import { clientIp, resolveGeo } from '../../utils/deviceGeo'
import { recordSecurityEvent } from '../../utils/securityRows'
import type { SecurityEventKind } from '~/utils/security/securityContract'

/** Only these can be reported from a browser, and each has a check below. */
const REPORTABLE = ['mfa_enabled', 'mfa_disabled', 'password_changed'] as const
type ReportableKind = (typeof REPORTABLE)[number]

function isReportable(value: unknown): value is ReportableKind {
  return typeof value === 'string' && (REPORTABLE as readonly string[]).includes(value)
}

/** How recently auth.users.updated_at must have moved for "I just changed my
 *  password" to be believable. Generous enough for a slow round trip, short enough
 *  that an unrelated profile write from last week can't be borrowed as evidence. */
const PASSWORD_CHANGE_WINDOW_MS = 2 * 60 * 1000

export default defineEventHandler(async (event): Promise<{ recorded: boolean }> => {
  const user = await serverSupabaseUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Sign in first' })
  const userId = authUserId(user)

  const body = await readBody<{ kind?: unknown }>(event)
  if (!isReportable(body?.kind)) {
    throw createError({ statusCode: 400, statusMessage: 'Unknown security event' })
  }
  const kind: ReportableKind = body.kind

  const supabase = serviceRoleClient()

  let subject: string | null = null
  if (kind === 'mfa_enabled' || kind === 'mfa_disabled') {
    const { data, error } = await supabase.auth.admin.mfa.listFactors({ userId })
    if (error) throw createError({ statusCode: 502, statusMessage: 'Could not read your security factors' })
    const verified = (data?.factors ?? []).filter((f) => f.status === 'verified')
    const agrees = kind === 'mfa_enabled' ? verified.length > 0 : verified.length === 0
    if (!agrees) return { recorded: false }
    subject = verified[0]?.friendly_name ?? null
  } else {
    const { data, error } = await supabase.auth.admin.getUserById(userId)
    if (error) throw createError({ statusCode: 502, statusMessage: 'Could not read your account' })
    const updatedAt = Date.parse(data?.user?.updated_at ?? '')
    if (!Number.isFinite(updatedAt) || Date.now() - updatedAt > PASSWORD_CHANGE_WINDOW_MS) {
      return { recorded: false }
    }
  }

  const ip = clientIp(event)
  const geo = await resolveGeo(event, ip)
  const recorded = await recordSecurityEvent(supabase, userId, {
    kind: kind as SecurityEventKind,
    ip,
    city: geo.city,
    country: geo.country,
    countryCode: geo.countryCode,
    subject
  })

  return { recorded }
})
