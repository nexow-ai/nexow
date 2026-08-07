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
