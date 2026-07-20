import { serverSupabaseServiceRole } from '#supabase/server'
import type { Database } from '~/types/database.types'
import type { PublicProfileSnapshot } from '~/types/profileFeed'

type PublicProfile = Database['public']['Tables']['profiles']['Row']
type FeedPost = Database['public']['Tables']['profile_posts']['Row']
type FeedMedia = Database['public']['Tables']['profile_post_media']['Row']

const USERNAME_RE = /^[a-z0-9_]{3,24}$/

export default defineEventHandler(async (event): Promise<PublicProfileSnapshot> => {
  const raw = String(getRouterParam(event, 'username') ?? '').replace(/^@/, '').trim().toLowerCase()
  if (!USERNAME_RE.test(raw)) {
    throw createError({ statusCode: 404, statusMessage: 'Profile not found' })
  }

  const client = serverSupabaseServiceRole<Database>(event)
  const { data: profile, error: profileError } = await client
    .from('profiles')
    .select('*')
    .eq('username', raw)
    .maybeSingle()

  if (profileError) {
    console.error('[nexow] public profile lookup failed', profileError)
    throw createError({ statusCode: 500, statusMessage: 'Could not load profile' })
  }
  if (!profile) return { profile: null, posts: [], counts: { posts: 0, followers: 0, following: 0 } }

  // The profiles row carries internal columns (storage mode); normalize before
  // shipping the snapshot to the world.
  profile.storage_mode = 'cloud'

  const [{ data: posts, error: postsError }, postsCount, followersCount, followingCount] = await Promise.all([
    client
      .from('profile_posts')
      .select('*')
      .eq('profile_id', profile.id)
      .order('pinned_at', { ascending: false, nullsFirst: false })
      .order('created_at', { ascending: false })
      .limit(50),
    client.from('profile_posts').select('id', { count: 'exact', head: true }).eq('profile_id', profile.id),
    client.from('profile_follows').select('follower_id', { count: 'exact', head: true }).eq('following_id', profile.id),
    client.from('profile_follows').select('follower_id', { count: 'exact', head: true }).eq('follower_id', profile.id)
  ])

  if (postsError) {
    console.error('[nexow] public profile posts lookup failed', postsError)
    throw createError({ statusCode: 500, statusMessage: 'Could not load feed' })
  }

  const rows = posts ?? []
  const mediaByPost = new Map<string, FeedMedia[]>()
  if (rows.length) {
    const { data: media, error: mediaError } = await client
      .from('profile_post_media')
      .select('*')
      .in('post_id', rows.map((post) => post.id))
      .order('position', { ascending: true })
    if (mediaError) {
      console.error('[nexow] public profile media lookup failed', mediaError)
      throw createError({ statusCode: 500, statusMessage: 'Could not load feed media' })
    }
    for (const item of media ?? []) {
      const list = mediaByPost.get(item.post_id) ?? []
      list.push(item)
      mediaByPost.set(item.post_id, list)
    }
  }

  return {
    profile,
    posts: rows.map((post) => ({
      ...post,
      artifact: sanitizePostArtifact(post.kind, post.artifact),
      media: mediaByPost.get(post.id) ?? []
    })),
    counts: {
      posts: postsCount.count ?? rows.length,
      followers: followersCount.count ?? 0,
      following: followingCount.count ?? 0
    }
  }
})
