// Step-up for the cloud secrets vault (Settings → Security, Sponsor).
//
// The vault is where an account's API keys and connection credentials live, so it
// is the one surface where "a valid session" is not a high enough bar. With this on,
// a session must ALSO have cleared the account's second factor (aal2) before the
// vault will open — which means a stolen password, or a stolen refresh token, buys
// a signed-in browser that still cannot read a single key.
//
// A middleware rather than a check inside each handler, on purpose: the failure
// mode of the per-handler shape is a vault route added later that nobody remembers
// to guard, and a step-up control with a hole in it is worse than none, because
// people stop watching the door they think is locked.
//
// Ordered `2.` so it runs after the connection guards (`1.ipblock`): a refused
// country should say "wrong country", not "verify your authenticator".
//
// Fails OPEN on an unreadable policy, like its neighbour — a database hiccup must
// not lock an account out of its own credentials. What it must never do is fail
// open on a KNOWN policy, which is why the aal check happens only after the policy
// read has succeeded.

import type { JwtPayload } from '@supabase/supabase-js'
import { requestUserClaims } from '../utils/requestUser'
import { cachedSecurityPolicy } from '../utils/securityPolicyCache'
import { hasClearedSecondFactor } from '../utils/sessionAal'
import { serviceRoleClient } from '../utils/supabaseService'

/** Only the routes that actually move secrets. `/api/vault/health` reports whether
 *  the deployment has a vault key at all and carries nothing sensitive — gating it
 *  would only turn a configuration answer into a login puzzle. */
const GUARDED = ['/api/vault/list', '/api/vault/set', '/api/vault/delete']
/** The mobile widget frame's own listing — the same secrets, decrypted, so the
 *  same door (server/api/mobile/widgets/[id]/connections.get.ts). */
const MOBILE_LISTING = /^\/api\/mobile\/widgets\/[^/]+\/connections$/

export function guardsVaultSecrets(path: string): boolean {
  return GUARDED.some((prefix) => path.startsWith(prefix)) || MOBILE_LISTING.test(path)
}

export default defineEventHandler(async (event) => {
  const path = (event.path || '').split('?')[0] ?? ''
  if (!guardsVaultSecrets(path)) return

  // Cookie or Bearer: the mobile app saves keys from the phone with a token,
  // and its `aal` claim is the same signed one the cookie session carries.
  let user: JwtPayload | null = null
  try {
    user = await requestUserClaims(event)
  } catch {
    // The route will 401 on its own; nothing to step up.
    return
  }
  const userId = (user?.sub ?? (user as { id?: string } | null)?.id) ?? null
  if (!userId) return

  // Already at aal2 — nothing to check, and no reason to read the policy.
  if (hasClearedSecondFactor(user)) return

  const supabase = serviceRoleClient()
  const guard = await cachedSecurityPolicy(supabase, userId)
  if (!guard?.policy.requireMfaForVault) return

  // Refusing is settled by this point; the only question left is what to TELL the
  // caller. Spending a recovery code removes the factor while this guard stays
  // armed, which leaves a session that is asked to "verify your authenticator app"
  // when the account no longer has one — a dead end that reads like a bug. One
  // admin lookup (on an already-terminal path, never on a hot one) tells the two
  // situations apart: step up with the factor you have, or set a new one up.
  const { data: factors, error } = await supabase.auth.admin.mfa.listFactors({ userId })
  // Unreadable factor list: assume the ordinary case rather than telling someone
  // who still has their authenticator to throw it away and enrol again.
  const enrolled = error ? true : !!factors?.factors?.some((f) => f.status === 'verified')

  throw createError({
    statusCode: 403,
    statusMessage: enrolled
      ? 'Verify your authenticator app to unlock your stored keys'
      : 'Set two-factor authentication up again to unlock your stored keys',
    data: { stepUp: enrolled ? 'mfa' : 'enrol' }
  })
})
