// Social + reputation counts shown on on-device account switcher cards.
//
// Posts / followers / likes are publicly readable (same as profile heroes).
// Contacts and full reputation are RLS / owner-scoped, so only pass
// `owner: true` for the currently signed-in account — never for a parked one
// (that would silently resolve to 0 and wipe a good cached value).

import type { SupabaseClient } from '@supabase/supabase-js'
import type { StoredAccountStats } from '~/accounts/db'
import { computeReputation } from '~/utils/reputation'
import { loadReputationStats } from '~/utils/reputationLoad'

export async function fetchAccountCardStats(
  client: SupabaseClient,
  userId: string,
  opts: {
    /** Live session is this user — also load contacts + reputation. */
    owner: boolean
    /** Account created_at ISO (from the live Supabase user). Owner-only. */
    createdAt?: string | null
  }
): Promise<StoredAccountStats> {
  if (opts.owner) {
    const reputationStats = await loadReputationStats(client, userId, opts.createdAt)
    // Prefer an exact post count when the capped scan may have truncated.
    const postsExact = reputationStats.posts < 1000
      ? reputationStats.posts
      : (await client.from('profile_posts').select('id', { count: 'exact', head: true }).eq('profile_id', userId)).count
        ?? reputationStats.posts

    return {
      posts: postsExact,
      likes: reputationStats.likesReceived,
      followers: reputationStats.followers,
      contacts: reputationStats.contacts,
      reputation: computeReputation(reputationStats).points
    }
  }

  const [postsCount, likesRows, followers] = await Promise.all([
    client.from('profile_posts').select('id', { count: 'exact', head: true }).eq('profile_id', userId),
    client.from('profile_posts').select('like_count').eq('profile_id', userId).limit(1000),
    client.from('profile_follows').select('follower_id', { count: 'exact', head: true }).eq('following_id', userId)
  ])

  return {
    posts: postsCount.count ?? 0,
    likes: (likesRows.data ?? []).reduce((sum, row) => sum + (row.like_count ?? 0), 0),
    followers: followers.count ?? 0,
    contacts: 0,
    reputation: 0
  }
}
