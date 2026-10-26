// Which columns of `profiles` a browser may ask for.
//
// Since 0138 the marketplace identity columns — `payout_wallet` and the
// `marketplace_terms_*` set — are not granted to `anon` or `authenticated`, so a
// `select('*')` on this table is no longer a query that returns fewer columns: it is
// a query that FAILS, because Postgres refuses the whole `*` expansion when one
// column in it is not readable. Every browser-side read therefore names its columns,
// and names them from here so there is one list to change.
//
// The owner's own private values come back through `my_marketplace_identity()`
// instead — a column grant is role-wide and cannot say "your own row", which is
// exactly the distinction that was missing.

/** Every publicly readable column of `profiles`, as a PostgREST select list.
 *
 *  A string literal (not `.join` → `string`) so supabase-js can type the result as
 *  those columns rather than `GenericStringError`. */
export const PROFILE_PUBLIC_COLUMNS =
  'id, username, display_name, description, avatar_url, banner_url, country_code, accent_color, show_country_on_posts, show_accent_on_posts, default_post_visibility, profile_theme_preset, profile_theme, showcase_badges, storage_mode, is_official, updated_at' as const

/** Columns of `profiles` revoked from anon/authenticated since 0138. */
export type ProfilePrivateColumn =
  | 'payout_wallet'
  | 'marketplace_terms_version'
  | 'marketplace_terms_wallet'
  | 'marketplace_terms_signature'
  | 'marketplace_terms_signed_at'

/** The caller's own marketplace identity, as `my_marketplace_identity()` returns it.
 *  The terms SIGNATURE is deliberately absent — nothing in the client verifies or
 *  re-sends it, so the RPC reports only whether one exists. */
export interface MarketplaceIdentity {
  payoutWallet: string | null
  termsVersion: number | null
  termsWallet: string | null
  termsSignedAt: string | null
  termsSigned: boolean
}

export const EMPTY_MARKETPLACE_IDENTITY: MarketplaceIdentity = {
  payoutWallet: null,
  termsVersion: null,
  termsWallet: null,
  termsSignedAt: null,
  termsSigned: false
}

/** Normalize the RPC's jsonb into the shape above. Returns the empty identity for a
 *  signed-out caller, which the RPC answers with `{}`. */
export function toMarketplaceIdentity(raw: unknown): MarketplaceIdentity {
  if (!raw || typeof raw !== 'object') return { ...EMPTY_MARKETPLACE_IDENTITY }
  const r = raw as Record<string, unknown>
  return {
    payoutWallet: typeof r.payoutWallet === 'string' ? r.payoutWallet : null,
    termsVersion: typeof r.termsVersion === 'number' ? r.termsVersion : null,
    termsWallet: typeof r.termsWallet === 'string' ? r.termsWallet : null,
    termsSignedAt: typeof r.termsSignedAt === 'string' ? r.termsSignedAt : null,
    termsSigned: r.termsSigned === true
  }
}
