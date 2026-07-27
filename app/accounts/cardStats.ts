// Social counts shown on on-device account switcher cards.
//
// Posts / followers / likes are publicly readable (same as profile heroes).
// Contacts are RLS-scoped to the live session, so only pass `contacts: true`
// for the currently signed-in account — never for a parked one (that would
// silently resolve to 0 and wipe a good cached value).

import type { SupabaseClient } from '@supabase/supabase-js'
import type { StoredAccountStats } from '~/accounts/db'

export async function fetchAccountCardStats(
  client: SupabaseClient,
  userId: string,
  opts: { contacts: boolean }
): Promise<StoredAccountStats> {
  const postsCountQuery = client
    .from('profile_posts')
    .select('id', { count: 'exact', head: true })
    .eq('profile_id', userId)
  // like_count lives on the post row; cap the sum scan like useReputation.
  const likesQuery = client
    .from('profile_posts')
    .select('like_count')
    .eq('profile_id', userId)
    .limit(1000)
  const followersQuery = client
    .from('profile_follows')
    .select('follower_id', { count: 'exact', head: true })
    .eq('following_id', userId)
  const contactsQuery = opts.contacts
    ? client
      .from('profile_contacts')
      .select('profile_a', { count: 'exact', head: true })
      .or(`profile_a.eq.${userId},profile_b.eq.${userId}`)
    : null

  const [postsCount, likesRows, followers, contacts] = await Promise.all([
    postsCountQuery,
    likesQuery,
    followersQuery,
    contactsQuery
  ])

  return {
    posts: postsCount.count ?? 0,
    likes: (likesRows.data ?? []).reduce((sum, row) => sum + (row.like_count ?? 0), 0),
    followers: followers.count ?? 0,
    contacts: contacts?.count ?? 0
  }
}
