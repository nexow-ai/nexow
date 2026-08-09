// One scrub for every anonymous surface that ships a `profiles` row.
//
// Three routes hydrate a public snapshot with the SERVICE ROLE — public-profile,
// public-post and public-screen — because they answer signed-out callers and bake
// their JSON into SSR'd HTML, which RLS and column grants would otherwise refuse.
// Service role bypasses both, so every column on `profiles` ships from these routes
// by default and the only thing standing between the table and the open internet is
// remembering to blank the private ones.
//
// It was remembered in exactly one of the three. `public-profile` scrubbed the
// marketplace columns and honoured `show_country_on_posts`; `public-post` returned
// the author row untouched, and `public-screen` normalized `storage_mode` and nothing
// else. So an anonymous `GET /api/public-post/<id>` handed back the author's payout
// wallet and the signature over their seller terms — the precise data 0138 revokes
// from every authenticated client, reachable with no key at all.
//
// Hence a function rather than three careful blocks: a column added to `profiles`
// tomorrow is one place to think about, and the routes cannot disagree about what
// "public" means.

import type { Database } from '~/types/database.types'

type ProfileRow = Database['public']['Tables']['profiles']['Row']

/**
 * Blank everything on a profile row that is account state rather than profile
 * content. Mutates and returns the row it is given, so it can wrap a query result
 * inline.
 *
 *   payout_wallet / marketplace_terms_*  the seller's Solana address plus the
 *     signature over the seller terms. A buyer needs the address at checkout, which
 *     is a different request — publishing it on every profile view ties a
 *     pseudonymous handle to an on-chain identity whose balance and history anyone
 *     can read. Private at the database level since 0138; this keeps the service-role
 *     routes in step with that.
 *   country_code  the app gates this on `show_country_on_posts` everywhere it is
 *     RENDERED, but the raw value rides along in the payload regardless, which makes
 *     "don't show my country" a UI setting rather than a privacy one. Honour the flag
 *     at the source.
 *   storage_mode  internal (which storage tier the account runs on); normalized
 *     rather than nulled because callers read it as a plain string.
 */
export function scrubPublicProfile<T extends Partial<ProfileRow>>(profile: T): T {
  const row = profile as Partial<ProfileRow>

  row.storage_mode = 'cloud'

  row.payout_wallet = null
  row.marketplace_terms_wallet = null
  row.marketplace_terms_signature = null
  row.marketplace_terms_signed_at = null
  row.marketplace_terms_version = null

  if (!row.show_country_on_posts) row.country_code = null

  return profile
}
