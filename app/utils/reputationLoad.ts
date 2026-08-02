// Owner-scoped reputation snapshot loader shared by useReputation and the
// account-switcher card stats. Keep query lists here so badge stats don't drift.

import type { SupabaseClient } from '@supabase/supabase-js'
import { CONTACT_TAGS } from '~/utils/community/contactTags'
import { contactTagStatKey, type ContactTagStats, type ReputationStats } from '~/utils/reputation'
import { getLibrary, isDraftEntry } from '~/widgets/db'

const MS_PER_DAY = 86_400_000

/** Plenty for a real address book, and a bound on a query with no count head:
 *  per-tag totals need the rows themselves, not just how many there are. */
const CONTACT_TAG_ROW_CAP = 2000

/**
 * Per-tag totals plus how many distinct tags were used at all.
 *
 * Every registry tag gets a key even at zero, so a badge reads 0 rather than
 * undefined. `kinds` counts DISTINCT slugs including any the registry doesn't
 * know — the medal is for breadth of use, and an unrecognised tag the owner
 * applied is still a tag they used.
 */
function tallyContactTags(rows: Array<{ tag: string }>): ContactTagStats & { tagKindsUsed: number } {
  const counts = {} as ContactTagStats
  for (const tag of CONTACT_TAGS) counts[contactTagStatKey(tag)] = 0

  const kinds = new Set<string>()
  for (const row of rows) {
    if (!row?.tag) continue
    kinds.add(row.tag)
    const key = `${row.tag}Tags` as keyof ContactTagStats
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

export async function loadReputationStats(
  client: SupabaseClient,
  userId: string,
  createdAt?: string | null
): Promise<ReputationStats> {
  const [
    posts,
    commentsWritten,
    followers,
    following,
    contacts,
    assets,
    boards,
    bots,
    likesGiven,
    reactionsGiven,
    reportsFiled,
    dmThreads,
    contactTags,
    library
  ] = await Promise.all([
    client.from('profile_posts').select('like_count, comment_count, created_at').eq('profile_id', userId).limit(1000),
    client.from('profile_post_comments').select('id', { count: 'exact', head: true }).eq('profile_id', userId),
    client.from('profile_follows').select('follower_id', { count: 'exact', head: true }).eq('following_id', userId),
    client.from('profile_follows').select('follower_id', { count: 'exact', head: true }).eq('follower_id', userId),
    client.from('profile_contacts').select('profile_a', { count: 'exact', head: true }).or(`profile_a.eq.${userId},profile_b.eq.${userId}`),
    client.from('marketplace_assets').select('install_count').eq('author_id', userId).limit(1000),
    client.from('profile_boards').select('id', { count: 'exact', head: true }).eq('profile_id', userId),
    client.from('bots').select('id', { count: 'exact', head: true }).eq('user_id', userId),
    client.from('profile_post_likes').select('post_id', { count: 'exact', head: true }).eq('profile_id', userId),
    client.from('profile_post_reactions').select('post_id', { count: 'exact', head: true }).eq('profile_id', userId),
    client.from('community_reports').select('id', { count: 'exact', head: true }).eq('reporter_id', userId),
    client.from('dm_conversations').select('id', { count: 'exact', head: true }).or(`profile_a.eq.${userId},profile_b.eq.${userId}`),
    client.from('profile_contact_tags').select('tag').eq('owner_id', userId).limit(CONTACT_TAG_ROW_CAP),
    getLibrary()
  ])

  const postRows = posts.data ?? []
  const assetRows = assets.data ?? []
  const createdMs = createdAt ? Date.parse(createdAt) : Number.NaN

  return {
    ...tallyContactTags((contactTags.data ?? []) as Array<{ tag: string }>),
    posts: postRows.length,
    likesReceived: postRows.reduce((sum, row) => sum + (row.like_count ?? 0), 0),
    commentsReceived: postRows.reduce((sum, row) => sum + (row.comment_count ?? 0), 0),
    commentsWritten: commentsWritten.count ?? 0,
    followers: followers.count ?? 0,
    following: following.count ?? 0,
    contacts: contacts.count ?? 0,
    widgetsBuilt: library.filter((entry) => !isDraftEntry(entry)).length,
    assetsPublished: assetRows.length,
    installsReceived: assetRows.reduce((sum, row) => sum + (row.install_count ?? 0), 0),
    boards: boards.count ?? 0,
    bots: bots.count ?? 0,
    likesGiven: likesGiven.count ?? 0,
    reactionsGiven: reactionsGiven.count ?? 0,
    reportsFiled: reportsFiled.count ?? 0,
    nightPosts: postRows.filter((row) => isNightOwlHour(row.created_at as string | null)).length,
    dmThreads: dmThreads.count ?? 0,
    accountAgeDays: Number.isNaN(createdMs)
      ? 0
      : Math.max(0, Math.floor((Date.now() - createdMs) / MS_PER_DAY))
  }
}
