// Social + reputation counts shown on on-device account switcher cards.
//
// Posts / followers / likes are publicly readable (same as profile heroes).
// Contacts and full reputation are RLS / owner-scoped, so only pass
// `owner: true` for the currently signed-in account — never for a parked one
// (that would silently resolve to 0 and wipe a good cached value).

import type { SupabaseClient } from '@supabase/supabase-js'
import type { StoredAccountStats } from '~/accounts/db'
import { computeReputation, type ReputationStats } from '~/utils/reputation'
import { getLibrary, isDraftEntry } from '~/widgets/db'

const MS_PER_DAY = 86_400_000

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
    return fetchOwnerCardStats(client, userId, opts.createdAt)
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

/** Owner path: one round of queries covers social counts + reputation inputs. */
async function fetchOwnerCardStats(
  client: SupabaseClient,
  userId: string,
  createdAt?: string | null
): Promise<StoredAccountStats> {
  const [posts, commentsWritten, followers, contacts, assets, boards, bots, library] = await Promise.all([
    client.from('profile_posts').select('like_count, comment_count').eq('profile_id', userId).limit(1000),
    client.from('profile_post_comments').select('id', { count: 'exact', head: true }).eq('profile_id', userId),
    client.from('profile_follows').select('follower_id', { count: 'exact', head: true }).eq('following_id', userId),
    client.from('profile_contacts').select('profile_a', { count: 'exact', head: true }).or(`profile_a.eq.${userId},profile_b.eq.${userId}`),
    client.from('marketplace_assets').select('install_count').eq('author_id', userId).limit(1000),
    client.from('profile_boards').select('id', { count: 'exact', head: true }).eq('profile_id', userId),
    client.from('bots').select('id', { count: 'exact', head: true }).eq('user_id', userId),
    getLibrary()
  ])

  const postRows = posts.data ?? []
  const assetRows = assets.data ?? []
  const createdMs = createdAt ? Date.parse(createdAt) : Number.NaN

  const reputationStats: ReputationStats = {
    posts: postRows.length,
    likesReceived: postRows.reduce((sum, row) => sum + (row.like_count ?? 0), 0),
    commentsReceived: postRows.reduce((sum, row) => sum + (row.comment_count ?? 0), 0),
    commentsWritten: commentsWritten.count ?? 0,
    followers: followers.count ?? 0,
    contacts: contacts.count ?? 0,
    widgetsBuilt: library.filter((entry) => !isDraftEntry(entry)).length,
    assetsPublished: assetRows.length,
    installsReceived: assetRows.reduce((sum, row) => sum + (row.install_count ?? 0), 0),
    boards: boards.count ?? 0,
    bots: bots.count ?? 0,
    accountAgeDays: Number.isNaN(createdMs)
      ? 0
      : Math.max(0, Math.floor((Date.now() - createdMs) / MS_PER_DAY))
  }

  // Prefer an exact post count when the capped scan may have truncated.
  const postsExact = postRows.length < 1000
    ? postRows.length
    : (await client.from('profile_posts').select('id', { count: 'exact', head: true }).eq('profile_id', userId)).count ?? postRows.length

  return {
    posts: postsExact,
    likes: reputationStats.likesReceived,
    followers: reputationStats.followers,
    contacts: reputationStats.contacts,
    reputation: computeReputation(reputationStats).points
  }
}
