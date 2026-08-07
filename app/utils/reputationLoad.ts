// Owner-scoped reputation snapshot loader shared by useReputation and the
// account-switcher card stats. Keep query lists here so badge stats don't drift.
//
// A SNAPSHOT IS A BURST. It is a burst of owner-scoped counts fired at once, and
// both callers want it at boot — so without the two guards below the app opened
// with ~28 concurrent queries, and Supabase answers a saturated pool with 503.
// PostgREST failures arrive as `{ error }` rather than a throw, so a refused
// count used to read `count ?? 0` and become a REAL ZERO on the card: an account
// with fifty followers showing none, indistinguishable from the truth.

import type { SupabaseClient } from '@supabase/supabase-js'
import { FRIEND_TAGS } from '~/utils/community/friendTags'
import { friendTagStatKey, type FriendTagStats, type ReputationStats } from '~/utils/reputation'
import { getLibrary, isDraftEntry } from '~/widgets/db'

const MS_PER_DAY = 86_400_000

/** Long enough for a saturated pool to drain, short enough that the card is not
 *  visibly late. One retry only: past that it is not congestion. */
const RETRY_DELAY_MS = 400

/** Snapshots in flight, keyed by what they measure. `createdAt` is in the key
 *  because it feeds accountAgeDays — two callers asking about the same user with
 *  a different creation date are asking two different questions. */
const inFlight = new Map<string, Promise<ReputationStats>>()

/**
 * Run a query, and give it exactly one more chance if it comes back refused.
 *
 * Takes a THUNK, not a promise: a Supabase query builder is single-use, so a
 * retry has to build a fresh one. A second failure is returned as-is — the
 * caller's `?? 0` then applies, which is the right floor for a stat that genuinely
 * cannot be read.
 */
async function retrying<T extends { error: unknown }>(run: () => PromiseLike<T>): Promise<T> {
  const first = await run()
  if (!first.error) return first
  await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS))
  return run()
}

/** Plenty for a real address book, and a bound on a query with no count head:
 *  per-tag totals need the rows themselves, not just how many there are. */
const FRIEND_TAG_ROW_CAP = 2000

/**
 * Per-tag totals plus how many distinct tags were used at all.
 *
 * Every registry tag gets a key even at zero, so a badge reads 0 rather than
 * undefined. `kinds` counts DISTINCT slugs including any the registry doesn't
 * know — the medal is for breadth of use, and an unrecognised tag the owner
 * applied is still a tag they used.
 */
function tallyFriendTags(rows: Array<{ tag: string }>): FriendTagStats & { tagKindsUsed: number } {
  const counts = {} as FriendTagStats
  for (const tag of FRIEND_TAGS) counts[friendTagStatKey(tag)] = 0

  const kinds = new Set<string>()
  for (const row of rows) {
    if (!row?.tag) continue
    kinds.add(row.tag)
    const key = `${row.tag}Tags` as keyof FriendTagStats
    if (key in counts) counts[key] += 1
  }
  return { ...counts, tagKindsUsed: kinds.size }
}

/** UTC hour window that counts as "night owl" grinding (00:00–04:59). */
function isNightOwlHour(iso: string | null | undefined): boolean {
  if (!iso) return false
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) return false
  const hour = new Date(ms).getUTCHours()
  return hour < 5
}

/**
 * The owner's reputation snapshot.
 *
 * Concurrent callers asking the same question share one burst: useReputation and
 * the account-switcher card both want it the moment the app opens, and firing the
 * dozen counts twice is what pushed the pool over. The entry is dropped as soon
 * as it settles — this collapses a stampede, it does not cache a stale snapshot.
 */
export function loadReputationStats(
  client: SupabaseClient,
  userId: string,
  createdAt?: string | null
): Promise<ReputationStats> {
  const key = `${userId}:${createdAt ?? ''}`
  const running = inFlight.get(key)
  if (running) return running

  const snapshot = loadSnapshot(client, userId, createdAt).finally(() => inFlight.delete(key))
  inFlight.set(key, snapshot)
  return snapshot
}

async function loadSnapshot(
  client: SupabaseClient,
  userId: string,
  createdAt?: string | null
): Promise<ReputationStats> {
  const [
    posts,
    commentsWritten,
    followers,
    following,
    friends,
    assets,
    boards,
    bots,
    likesGiven,
    reactionsGiven,
    reportsFiled,
    buildLikesGiven,
    buildReportsFiled,
    dmThreads,
    friendTags,
    library
  ] = await Promise.all([
    retrying(() => client.from('profile_posts').select('like_count, comment_count, created_at').eq('profile_id', userId).limit(1000)),
    retrying(() => client.from('profile_post_comments').select('id', { count: 'exact', head: true }).eq('profile_id', userId)),
    retrying(() => client.from('profile_follows').select('follower_id', { count: 'exact', head: true }).eq('following_id', userId)),
    retrying(() => client.from('profile_follows').select('follower_id', { count: 'exact', head: true }).eq('follower_id', userId)),
    retrying(() => client.from('profile_friends').select('profile_a', { count: 'exact', head: true }).or(`profile_a.eq.${userId},profile_b.eq.${userId}`)),
    retrying(() => client.from('marketplace_assets').select('install_count').eq('author_id', userId).limit(1000)),
    retrying(() => client.from('profile_boards').select('id', { count: 'exact', head: true }).eq('profile_id', userId)),
    retrying(() => client.from('bots').select('id', { count: 'exact', head: true }).eq('user_id', userId)),
    retrying(() => client.from('profile_post_likes').select('post_id', { count: 'exact', head: true }).eq('profile_id', userId)),
    retrying(() => client.from('profile_post_reactions').select('post_id', { count: 'exact', head: true }).eq('profile_id', userId)),
    retrying(() => client.from('community_reports').select('id', { count: 'exact', head: true }).eq('reporter_id', userId)),
    retrying(() => client.from('widget_build_likes').select('id', { count: 'exact', head: true }).eq('liker_id', userId)),
    retrying(() => client.from('widget_build_reports').select('id', { count: 'exact', head: true }).eq('reporter_id', userId)),
    retrying(() => client.from('dm_conversations').select('id', { count: 'exact', head: true }).or(`profile_a.eq.${userId},profile_b.eq.${userId}`)),
    retrying(() => client.from('profile_friend_tags').select('tag').eq('owner_id', userId).limit(FRIEND_TAG_ROW_CAP)),
    getLibrary()
  ])

  const postRows = posts.data ?? []
  const assetRows = assets.data ?? []
  const createdMs = createdAt ? Date.parse(createdAt) : Number.NaN

  return {
    ...tallyFriendTags((friendTags.data ?? []) as Array<{ tag: string }>),
    posts: postRows.length,
    likesReceived: postRows.reduce((sum, row) => sum + (row.like_count ?? 0), 0),
    commentsReceived: postRows.reduce((sum, row) => sum + (row.comment_count ?? 0), 0),
    commentsWritten: commentsWritten.count ?? 0,
    followers: followers.count ?? 0,
    following: following.count ?? 0,
    friends: friends.count ?? 0,
    widgetsBuilt: library.filter((entry) => !isDraftEntry(entry)).length,
    assetsPublished: assetRows.length,
    installsReceived: assetRows.reduce((sum, row) => sum + (row.install_count ?? 0), 0),
    boards: boards.count ?? 0,
    bots: bots.count ?? 0,
    likesGiven: likesGiven.count ?? 0,
    reactionsGiven: reactionsGiven.count ?? 0,
    reportsFiled: reportsFiled.count ?? 0,
    buildLikesGiven: buildLikesGiven.count ?? 0,
    buildReportsFiled: buildReportsFiled.count ?? 0,
    nightPosts: postRows.filter((row) => isNightOwlHour(row.created_at as string | null)).length,
    dmThreads: dmThreads.count ?? 0,
    accountAgeDays: Number.isNaN(createdMs)
      ? 0
      : Math.max(0, Math.floor((Date.now() - createdMs) / MS_PER_DAY))
  }
}
