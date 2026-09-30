// Reading the session's authenticator assurance level from the JWT.
//
// GoTrue stamps `aal` into the access token: `aal1` for a session that presented
// one factor (password / OAuth), `aal2` for one that has since cleared a second
// factor. The claim is signed, so a server route can trust it without a round trip
// — which is what makes step-up gating cheap enough to put in front of the vault.
//
// Deliberately conservative on the unknown case: a token without the claim is
// treated as aal1, so a route that DEMANDS aal2 refuses rather than waves through
// anything it can't classify.

import type { JwtPayload } from '@supabase/supabase-js'

export type Aal = 'aal1' | 'aal2'

export function sessionAal(user: JwtPayload | null | undefined): Aal {
  return (user as { aal?: unknown } | null | undefined)?.aal === 'aal2' ? 'aal2' : 'aal1'
}

export function hasClearedSecondFactor(user: JwtPayload | null | undefined): boolean {
  return sessionAal(user) === 'aal2'
}

/** The slice of the service-role client this module reads factors through. */
export interface FactorLister {
  auth: {
    admin: {
      mfa: {
        listFactors: (params: { userId: string }) => Promise<{
          data: { factors?: Array<{ status?: string }> } | null
          error: unknown
        }>
      }
    }
  }
}

/**
 * Whether RLS's "Second factor required" policy (migration 0101) is hiding this
 * account's owner-scoped rows from [user]'s session: the session is aal1 AND the
 * account has a VERIFIED factor (session_meets_mfa() in SQL, restated here).
 *
 * An empty RLS read on such a session is not "nothing there" — it is "not shown
 * yet". A route that answers it with an empty list tells the caller something
 * false (the mobile widget frame used to say "Connect OANDA" to a connected
 * account). An unreadable factor list answers false: the caller keeps its
 * ordinary empty answer rather than asking for a code the account may not have.
 */
export async function secondFactorHidesRows(
  user: JwtPayload | null | undefined,
  service: FactorLister,
  userId: string
): Promise<boolean> {
  if (hasClearedSecondFactor(user)) return false
  try {
    const { data, error } = await service.auth.admin.mfa.listFactors({ userId })
    if (error) return false
    return !!data?.factors?.some((f) => f.status === 'verified')
  } catch {
    return false
  }
}
