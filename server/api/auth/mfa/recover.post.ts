// Spend a recovery code to get back into an account whose authenticator is gone.
//
// What a code buys, precisely: it REMOVES the account's two-factor factors, taking
// the account back to password-only. It does not mint a session and it does not
// raise this session's assurance level. That boundary is deliberate — a static
// string that could grant aal2 would be a second password with the security of
// whatever the user wrote it on, and every "2FA bypass" incident in the wild is
// some version of that. Removing the factor is the honest maximum: the caller has
// already proven the password (they hold an aal1 session), and the code proves they
// held the recovery sheet.
//
// Consumption is single-use and marked rather than deleted, so the security log can
// truthfully say a code was spent and the panel can show how many are left.
//
// Rate limited hard, per account: /api/auth/* already carries a per-IP budget, but
// the thing worth bounding here is guesses against ONE account from anywhere. Ten
// attempts an hour against 50 bits of entropy is not a search anyone finishes.
// The counter lives in Postgres (migration 0099), not in this process — a budget
// that is the security control itself must not multiply by instance count.

import { serverSupabaseUser } from '#supabase/server'
import { authUserId } from '../../../utils/authUserId'
import { serviceRoleClient } from '../../../utils/supabaseService'
import { type RateLimitState } from '../../../utils/rateLimit'
import { hitSharedRateLimit, RATE_BUCKET } from '../../../utils/sharedRateLimit'
import { clientIp, resolveGeo } from '../../../utils/deviceGeo'
import { recordSecurityEvent } from '../../../utils/securityRows'
import {
  hashRecoveryCode,
  isRecoveryCodeShape,
  type RecoveryConsumeResponse
} from '~/utils/security/securityContract'

/** Fallback for the per-account guess budget, used only when the shared counter in
 *  Postgres cannot be reached. The real budget is cluster-wide (0092) — a
 *  per-process one would multiply by instance count, which is how a documented
 *  "10 an hour" quietly becomes "10 per instance an hour". */
const attempts = new Map<string, RateLimitState>()
const MAX_ATTEMPTS = 10
const ATTEMPT_WINDOW_MS = 60 * 60 * 1000

export default defineEventHandler(async (event): Promise<RecoveryConsumeResponse> => {
  const user = await serverSupabaseUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Sign in with your password first' })
  const userId = authUserId(user)

  const body = await readBody<{ code?: unknown }>(event)
  if (!isRecoveryCodeShape(body?.code)) {
    throw createError({ statusCode: 400, statusMessage: 'That is not a recovery code' })
  }

  const supabase = serviceRoleClient()

  const budget = await hitSharedRateLimit(
    supabase, RATE_BUCKET.mfaRecover, userId, MAX_ATTEMPTS, ATTEMPT_WINDOW_MS, attempts
  )
  if (!budget.allowed) {
    throw createError({
      statusCode: 429,
      statusMessage: 'Too many recovery attempts — try again later',
      data: { retryAfter: budget.retryAfter }
    })
  }

  const codeHash = await hashRecoveryCode(String(body.code))

  // One statement does the lookup AND the claim: `is('used_at', null)` in the
  // WHERE means two concurrent requests carrying the same code can't both win —
  // the second updates zero rows. (A plain select-then-update would race.)
  const { data: claimed, error: claimError } = await supabase
    .from('user_mfa_recovery_codes')
    .update({ used_at: new Date().toISOString() })
    .eq('user_id', userId)
    .eq('code_hash', codeHash)
    .is('used_at', null)
    .select('id')
  if (claimError) throw createError({ statusCode: 500, statusMessage: 'Could not check that code' })
  if (!claimed?.length) {
    // One message for "wrong code" and "already used". Distinguishing them would
    // tell an attacker which of their guesses was once real.
    throw createError({ statusCode: 403, statusMessage: 'That code is not valid' })
  }

  // Remove every factor. Deleting a VERIFIED factor also ends the account's other
  // sessions at GoTrue, which is the right blast radius: if you're using a recovery
  // code, you no longer know which sessions are yours.
  const { data: factors, error: listError } = await supabase.auth.admin.mfa.listFactors({ userId })
  if (listError) throw createError({ statusCode: 502, statusMessage: 'Could not read your security factors' })

  let removed = 0
  for (const factor of factors?.factors ?? []) {
    const { error } = await supabase.auth.admin.mfa.deleteFactor({ id: factor.id, userId })
    if (error) console.warn('[security] could not delete factor', factor.id, error.message)
    else removed++
  }

  const { count } = await supabase
    .from('user_mfa_recovery_codes')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
    .is('used_at', null)

  const geo = await resolveGeo(event, clientIp(event))
  await recordSecurityEvent(supabase, userId, {
    kind: 'mfa_recovered',
    ip: clientIp(event),
    city: geo.city,
    country: geo.country,
    countryCode: geo.countryCode,
    subject: `${removed} factor(s) removed`
  })

  return { ok: true, removed, remaining: count ?? 0 }
})
