import { serverSupabaseServiceRole } from '#supabase/server'
import type { Database } from '~/types/database.types'
import type { PublicProfileSnapshot } from '~/types/profileFeed'

type PublicProfile = Database['public']['Tables']['profiles']['Row']
type FeedPost = Database['public']['Tables']['profile_posts']['Row']
type FeedMedia = Database['public']['Tables']['profile_post_media']['Row']
type BoardItemRow = Database['public']['Tables']['profile_board_items']['Row']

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
  if (!profile) return { profile: null, posts: [], boards: [], counts: { posts: 0, followers: 0, following: 0 } }

  // The profiles row carries internal columns (storage mode); normalize before
  // shipping the snapshot to the world.
  profile.storage_mode = 'cloud'

  // Service role bypasses RLS: this anonymous snapshot only ships public
  // posts. Signed-in viewers see restricted tiers through the RLS-filtered
  // client queries (profile_activity RPC / direct selects).
  const { data: posts, error: postsError } = await client
    .from('profile_posts')
    .select('id, profile_id, body, kind, artifact, visibility, like_count, comment_count, install_count, pinned_at, created_at, updated_at')
    .eq('profile_id', profile.id)
    .eq('visibility', 'public')
    .order('pinned_at', { ascending: false, nullsFirst: false })
    .order('created_at', { ascending: false })
    .limit(50)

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

  // Public moodboards ride along so the Boards tab is SSR'd/indexable. The
  // service-role client bypasses RLS — filter visibility explicitly.
  const { data: boards, error: boardsError } = await client
    .from('profile_boards')
    .select('*')
    .eq('profile_id', profile.id)
    .eq('visibility', 'public')
    .order('is_featured', { ascending: false })
    .order('position', { ascending: true })
    .order('created_at', { ascending: true })
  if (boardsError) {
    console.error('[nexow] public profile boards lookup failed', boardsError)
    throw createError({ statusCode: 500, statusMessage: 'Could not load boards' })
  }

  const itemsByBoard = new Map<string, BoardItemRow[]>()
  if (boards?.length) {
    const { data: boardItems, error: itemsError } = await client
      .from('profile_board_items')
      .select('*')
      .in('board_id', boards.map((board) => board.id))
      .order('position', { ascending: true })
      .order('created_at', { ascending: true })
    if (itemsError) {
      console.error('[nexow] public profile board items lookup failed', itemsError)
      throw createError({ statusCode: 500, statusMessage: 'Could not load boards' })
    }
    for (const item of boardItems ?? []) {
      const list = itemsByBoard.get(item.board_id) ?? []
      list.push(item)
      itemsByBoard.set(item.board_id, list)
    }
  }

  return {
    profile,
    posts: rows.map((post) => ({
      ...post,
      artifact: sanitizePostArtifact(post.kind, post.artifact),
      media: mediaByPost.get(post.id) ?? []
    })),
    boards: (boards ?? []).map((board) => ({
      board,
      items: (itemsByBoard.get(board.id) ?? []).map((item) => ({
        ...item,
        // Widget snapshots are sanitized at rest (0069 trigger); re-running the
        // shared sanitizer is cheap defense in depth for pre-trigger rows.
        artifact: item.kind === 'widget' ? sanitizePostArtifact('widget', item.artifact) : null
      }))
    })),
    // Keep the public page's SSR path lean: exact social counts are loaded by
    // the client after the profile is visible.
    counts: {
      posts: rows.length,
      followers: 0,
      following: 0
    }
  }
})
