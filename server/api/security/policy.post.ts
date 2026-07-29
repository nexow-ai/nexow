// Save the account's security policy — the write side of the two paid controls.
//
// The client cannot write this table (RLS grants SELECT only), and that is the
// whole point: `allowed_countries` is a guard the SERVER enforces on every
// heartbeat, so a session that could edit its own policy row could switch the guard
// off in the same breath as tripping it. Everything arrives here as a request.
//
// Three rules, applied in this order:
//
//   1. ENTITLEMENT — a field the account's tier doesn't reach is rejected outright
//      (402) rather than silently dropped. A control that appears to save and then
//      does nothing is worse than one that says no.
//   2. SHAPE — country codes are normalized to ISO-3166-1 alpha-2, de-duplicated,
//      sorted and capped by the shared contract, so what's stored is what the
//      matcher will compare against.
//   3. LOCKOUT — turning the guard on from a country that isn't on the list would
//      refuse this very session at the next heartbeat. Refused with a specific
//      error naming the country, because "saved!" followed by being locked out of
//      your own account is the single worst outcome this feature can produce.

import { serverSupabaseUser } from '#supabase/server'
import { authUserId } from '../../utils/authUserId'
import { serviceRoleClient } from '../../utils/supabaseService'
import { clientIp, resolveGeo } from '../../utils/deviceGeo'
import {
  entitledTo,
  readPolicyState,
  recordSecurityEvent,
  writeSecurityPolicy
} from '../../utils/securityRows'
import { invalidateSecurityPolicy } from '../../utils/securityPolicyCache'
import {
  MAX_ALLOWED_COUNTRIES,
  normalizeCountryCode,
  normalizeCountryList,
  type PolicyUpdateRequest,
  type SecurityPolicy
} from '~/utils/security/securityContract'

export default defineEventHandler(async (event): Promise<{ policy: SecurityPolicy }> => {
  const user = await serverSupabaseUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Sign in first' })
  const userId = authUserId(user)

  const body = await readBody<PolicyUpdateRequest>(event)
  const supabase = serviceRoleClient()
  const { tier, stored } = await readPolicyState(supabase, userId)

  const next: SecurityPolicy = { ...stored }
  let touchedGuard = false

  if (typeof body?.alertsEnabled === 'boolean' && body.alertsEnabled !== stored.alertsEnabled) {
    if (body.alertsEnabled && !entitledTo(tier, 'alerts')) {
      throw createError({ statusCode: 402, statusMessage: 'Security alerts need a Supporter plan' })
    }
    next.alertsEnabled = body.alertsEnabled
  }

  if (typeof body?.requireMfaForVault === 'boolean' && body.requireMfaForVault !== stored.requireMfaForVault) {
    if (body.requireMfaForVault && !entitledTo(tier, 'vaultMfa')) {
      throw createError({ statusCode: 402, statusMessage: 'Vault step-up needs a Sponsor plan' })
    }
    next.requireMfaForVault = body.requireMfaForVault
  }

  if (Array.isArray(body?.allowedCountries)) {
    const requested = normalizeCountryList(body.allowedCountries)
    if (requested.join(',') !== stored.allowedCountries.join(',')) {
      if (requested.length && !entitledTo(tier, 'locationGuard')) {
        throw createError({ statusCode: 402, statusMessage: 'The location guard needs a Sponsor plan' })
      }
      // A list longer than the cap means the caller sent codes we silently dropped;
      // say so rather than storing a truncated guard.
      if (body.allowedCountries.length > MAX_ALLOWED_COUNTRIES) {
        throw createError({
          statusCode: 413,
          statusMessage: `Choose at most ${MAX_ALLOWED_COUNTRIES} countries`
        })
      }
      if (requested.length) {
        // Two-factor is a PRECONDITION for the guard, not a suggestion. The
        // middleware's only exemption for a refused country is the policy route on
        // an aal2 session (server/middleware/1.ipblock.ts) — so without a factor to
        // step up with, an unplanned trip would be a permanent lockout. Requiring
        // the factor is what turns "locked out" into "one code away".
        const { data: factors, error } = await supabase.auth.admin.mfa.listFactors({ userId })
        if (error) throw createError({ statusCode: 502, statusMessage: 'Could not read your security factors' })
        if (!factors?.factors?.some((f) => f.status === 'verified')) {
          throw createError({
            statusCode: 409,
            statusMessage: 'Turn on two-factor authentication first — it is your way back in from an untrusted country',
            data: { needsMfa: true }
          })
        }

        // Lockout check. An unknown country here is fine: the matcher fails open on
        // unknowns too, so the two agree about what would happen next.
        const here = normalizeCountryCode((await resolveGeo(event, clientIp(event))).countryCode)
        if (here && !requested.includes(here)) {
          throw createError({
            statusCode: 409,
            statusMessage: `Add ${here} first — you are connecting from there and this would lock you out`,
            data: { lockout: true, country: here }
          })
        }
      }
      next.allowedCountries = requested
      touchedGuard = true
    }
  }

  await writeSecurityPolicy(supabase, userId, next)
  // The middleware reads a 30-second cache; without this, widening your own guard
  // would appear not to work for half a minute — on the one route someone reaches
  // for while they are locked out.
  invalidateSecurityPolicy(userId)

  // Recorded AFTER the write, and with the NEW policy: switching alerts on should
  // put "you switched alerts on" at the bottom of the log it just started.
  await recordSecurityEvent(
    supabase,
    userId,
    {
      kind: 'policy_changed',
      subject: touchedGuard
        ? next.allowedCountries.join(', ') || 'location guard off'
        : null
    },
    { tier, policy: next }
  )

  return { policy: next }
})
