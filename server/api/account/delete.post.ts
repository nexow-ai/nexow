// Delete the caller's account — for real, everywhere.
//
// Web (cookie) and mobile (Bearer) both land here; `requestUserClaims` resolves
// either to the same verified JWT claims.
//
// THE GATES, in order:
//   401  no session.
//   200  { deleted: true, alreadyDeleted: true } — the auth user is already
//        gone (a retry after a success whose answer was lost). Nothing to guard.
//   400  the body's `confirm` is not `DELETE` or the account's `@username`.
//   403  { data: { stepUp: 'mfa' } } — the account has a verified second factor
//        and this session has not cleared it in the last ten minutes;
//        { data: { reauth: true } } — no second factor, and the session did not
//        sign in within the last ten minutes. See accountReauthDemand.
//
// THE STEPS, in order, each idempotent and each a hard stop on failure (502 with
// `data.step`), so a failure never leaves a half-deleted account that still pays:
//   billing  cancel live subscriptions, delete the Stripe customer. FIRST: an
//            account must never be erased while Stripe can still charge it.
//   storage  remove every object in every bucket (account_storage_objects, 0157).
//   data     prepare_account_deletion (0157): unpaid orders, handle snapshots.
//   account  auth.admin.deleteUser — the foreign keys do the rest (see the audit
//            in 0157's header for what is deleted and what is kept, anonymized).
// Then one row in account_deletion_log, which names nobody. A failed log write
// is reported, never allowed to turn a completed deletion into an error.

import { requestUserClaims } from '../../utils/requestUser'
import { serviceRoleClient } from '../../utils/supabaseService'
import { phonesConfig } from '../../utils/phones/config'
import { teardownAccountPhones } from '../../utils/phones/teardown'
import {
  accountDeletionConfirmed,
  accountReauthDemand,
  cancelAccountBilling,
  isAuthUserMissing,
  purgeAccountStorage,
  ACCOUNT_DELETION_WORD
} from '../../utils/accountDeletion'

export interface AccountDeletionResponse {
  deleted: true
  alreadyDeleted?: true
}

type Step = 'billing' | 'phones' | 'storage' | 'data' | 'account'

const STEP_MESSAGE: Record<Step, string> = {
  billing: 'Could not cancel your subscription. Nothing was deleted; try again.',
  phones: 'Could not release your phones. Your subscription is cancelled; try again to finish.',
  storage: 'Could not remove your files. Your subscription is cancelled; try again to finish.',
  data: 'Could not prepare your data for deletion. Try again to finish.',
  account: 'Could not delete your account. Try again to finish.'
}

function stepFailed(step: Step, err: unknown): never {
  // The cause goes to the log without the user id; the caller gets the step.
  console.error(`[account] deletion failed at ${step}:`, err instanceof Error ? err.message : err)
  throw createError({ statusCode: 502, statusMessage: STEP_MESSAGE[step], data: { step } })
}

export default defineEventHandler(async (event): Promise<AccountDeletionResponse> => {
  let claims: Awaited<ReturnType<typeof requestUserClaims>>
  try {
    claims = await requestUserClaims(event)
  } catch {
    throw createError({ statusCode: 401, statusMessage: 'Sign in first' })
  }
  const userId = typeof claims?.sub === 'string' ? claims.sub : null
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'Sign in first' })

  const body = await readBody<{ confirm?: unknown } | null>(event).catch(() => null)
  const supabase = serviceRoleClient()

  // ---- already gone? --------------------------------------------------------
  const { data: found, error: userError } = await supabase.auth.admin.getUserById(userId)
  if (userError || !found?.user) {
    if (isAuthUserMissing(userError) || (!userError && !found?.user)) {
      return { deleted: true, alreadyDeleted: true }
    }
    throw createError({ statusCode: 502, statusMessage: 'Could not read your account' })
  }

  // ---- typed confirmation ---------------------------------------------------
  const { data: profile } = await supabase.from('profiles').select('username').eq('id', userId).maybeSingle()
  const username = (profile as { username?: string | null } | null)?.username ?? null
  if (!accountDeletionConfirmed(body?.confirm, username)) {
    throw createError({
      statusCode: 400,
      statusMessage: `Type ${ACCOUNT_DELETION_WORD} to confirm`,
      data: { confirm: ACCOUNT_DELETION_WORD }
    })
  }

  // ---- re-verification -------------------------------------------------------
  const { data: factorData, error: factorError } = await supabase.auth.admin.mfa.listFactors({ userId })
  if (factorError) throw createError({ statusCode: 502, statusMessage: 'Could not read your security factors' })
  const hasVerifiedFactor = (factorData?.factors ?? []).some((f) => f.status === 'verified')

  const demand = accountReauthDemand(claims, {
    hasVerifiedFactor,
    lastSignInAt: found.user.last_sign_in_at ?? null
  })
  if (demand) {
    throw createError({
      statusCode: 403,
      statusMessage: 'stepUp' in demand
        ? 'Verify your authenticator app to delete your account'
        : 'Sign in again to delete your account',
      data: demand
    })
  }

  // ---- the steps ------------------------------------------------------------
  let billing: Awaited<ReturnType<typeof cancelAccountBilling>>
  try {
    billing = await cancelAccountBilling(event, supabase, userId)
  } catch (err) {
    // An unconfigured deploy with a customer on file cannot stop the billing:
    // that is a refusal, not a success.
    stepFailed('billing', err)
  }

  // Phones hold a number and a device at two providers that no cascade can
  // release. Before the data goes, while the rows still name them.
  try {
    const remaining = await teardownAccountPhones(supabase, userId, phonesConfig(event))
    if (remaining > 0) throw new Error(`${remaining} phone(s) still releasing`)
  } catch (err) {
    stepFailed('phones', err)
  }

  let storageRemoved: number
  try {
    storageRemoved = await purgeAccountStorage(supabase, userId)
  } catch (err) {
    stepFailed('storage', err)
  }

  const { error: prepareError } = await supabase.rpc('prepare_account_deletion', { p_user: userId })
  if (prepareError) stepFailed('data', prepareError)

  const { error: deleteError } = await supabase.auth.admin.deleteUser(userId)
  if (deleteError && !isAuthUserMissing(deleteError)) stepFailed('account', deleteError)

  // ---- the record -------------------------------------------------------------
  // Bearer means the app: the web signs in with the cookie. Read from the
  // request, not from anything the body claims.
  const surface = (event as { headers?: Headers }).headers?.get('authorization') ? 'mobile' : 'web'
  const { error: logError } = await supabase.from('account_deletion_log').insert({
    surface,
    second_factor: hasVerifiedFactor,
    subscriptions_cancelled: billing.subscriptionsCancelled,
    stripe_customer_removed: billing.customerRemoved,
    storage_objects_removed: storageRemoved
  })
  if (logError) console.warn('[account] deletion completed but was not logged:', logError.message)

  return { deleted: true }
})
