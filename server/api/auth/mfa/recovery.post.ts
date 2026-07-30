// Issue a fresh batch of two-factor recovery codes.
//
// Supabase gives us TOTP factors but no recovery codes, and an authenticator app
// lives on exactly one device that can be dropped in a river. Without a way back,
// "turn on 2FA" is a bet that nothing happens to your phone — which is why the
// enrolment flow refuses to finish until a batch has been generated and shown.
//
// The codes are generated HERE, with server entropy, and returned exactly once.
// Only their SHA-256 hashes are stored, so this response is the only moment the
// plaintext exists anywhere; nothing logs it, and re-reading the row later yields
// nothing usable.
//
// Requires a session that has already cleared the second factor (aal2). Generating
// codes from an aal1 session would hand a stolen password a permanent bypass of the
// factor it can't pass — the exact hole recovery codes are supposed to plug.
//
// Generating a batch RETIRES the previous one (rows are deleted, not kept), so the
// count the panel shows is never a lie about which codes still work.

import { serverSupabaseUser } from '#supabase/server'
import { authUserId } from '../../../utils/authUserId'
import { serviceRoleClient } from '../../../utils/supabaseService'
import { hasClearedSecondFactor } from '../../../utils/sessionAal'
import { recordSecurityEvent } from '../../../utils/securityRows'
import {
  formatRecoveryCode,
  generateRecoveryCodes,
  hashRecoveryCode,
  RECOVERY_CODE_COUNT,
  type RecoveryGenerateResponse
} from '~/utils/security/securityContract'

export default defineEventHandler(async (event): Promise<RecoveryGenerateResponse> => {
  const user = await serverSupabaseUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Sign in first' })
  const userId = authUserId(user)

  if (!hasClearedSecondFactor(user)) {
    throw createError({
      statusCode: 403,
      statusMessage: 'Verify your authenticator app before generating recovery codes'
    })
  }

  const supabase = serviceRoleClient()

  // A batch is only worth issuing against a factor that exists — otherwise the
  // codes would authorize removing nothing, which is a confusing thing to hand
  // someone alongside "keep these safe".
  const { data: factors, error: listError } = await supabase.auth.admin.mfa.listFactors({ userId })
  if (listError) throw createError({ statusCode: 502, statusMessage: 'Could not read your security factors' })
  if (!factors?.factors?.some((f) => f.status === 'verified')) {
    throw createError({ statusCode: 409, statusMessage: 'Set up an authenticator app first' })
  }

  const codes = generateRecoveryCodes(RECOVERY_CODE_COUNT)
  const batchId = crypto.randomUUID()
  const rows = await Promise.all(
    codes.map(async (code) => ({
      user_id: userId,
      code_hash: await hashRecoveryCode(code),
      batch_id: batchId
    }))
  )

  // Insert the new batch FIRST, then retire the old one. The other order would
  // leave a window with no working codes at all if the insert failed — and the
  // window this order leaves (both batches briefly valid) is harmless, because the
  // old codes were valid a moment ago anyway.
  const { error: insertError } = await supabase.from('user_mfa_recovery_codes').insert(rows)
  if (insertError) {
    throw createError({ statusCode: 500, statusMessage: 'Could not store your recovery codes' })
  }
  const { error: cleanupError } = await supabase
    .from('user_mfa_recovery_codes')
    .delete()
    .eq('user_id', userId)
    .neq('batch_id', batchId)
  if (cleanupError) {
    // The new batch is live and usable; a stale old batch is a bookkeeping wart,
    // not a reason to fail the request the user is staring at.
    console.warn('[security] could not retire the previous recovery batch:', cleanupError.message)
  }

  await recordSecurityEvent(supabase, userId, {
    kind: 'recovery_generated',
    subject: `${codes.length} codes`
  })

  // Formatted for reading (one dash); the server normalizes either spelling back.
  return { codes: codes.map(formatRecoveryCode) }
})
