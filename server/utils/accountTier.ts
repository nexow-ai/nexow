// The account's PAID tier, read server-side.
//
// One query, one rule: the `credit_accounts` row the Stripe webhook maintains,
// resolved through the same `appearanceTier` the client uses — so a plan means
// the same thing in a route handler as it does in the UI, including the two
// things that are easy to get wrong by hand (Partner resolves to `sponsor`, and
// `past_due` keeps entitlement while Stripe dunning runs).
//
// This started life inside securityRows.ts as `readSecurityTier`. Nothing about
// it was security-specific, and the second paid feature that needed it (web
// embeds) would otherwise have copied the query — so it lives here and
// readSecurityTier delegates. Nitro auto-imports every name in server/utils, so
// the client type stays local rather than becoming a third export of the same
// alias (see the note in securityRows.ts).

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import { appearanceTier, type AppearanceTier } from '~/billing/entitlements'

type TierClient = SupabaseClient<Database>

/** The account's tier. Falls back to 'free' on any read failure — a billing blip
 *  must never silently grant a paid feature, and must never keep enforcing one we
 *  can no longer confirm was paid for. */
export async function readAccountTier(supabase: TierClient, userId: string): Promise<AppearanceTier> {
  const { data, error } = await supabase
    .from('credit_accounts')
    .select('plan_key, subscription_status')
    .eq('user_id', userId)
    .maybeSingle()
  if (error || !data) return 'free'
  return appearanceTier(data.plan_key, data.subscription_status)
}
