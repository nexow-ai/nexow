import { serverSupabaseServiceRole } from '#supabase/server'
import type { Database } from '~/types/database.types'
import type { PublicProfileSnapshot } from '~/types/profileFeed'
import type { PublicSharedScreenSummary } from '~/types/sharedScreens'
import type { AssetBox } from '~/marketplace/assetTypes'

/** The layout wireframe of a shared screen's payload (free widgets + group
 *  boxes — the screenBoxes projection), computed here so the profile snapshot
 *  ships geometry + counts, never the widget code. */
function sharedScreenBoxes(payload: unknown): { boxes: AssetBox[]; widgetCount: number; groupCount: number } {
  const p = (payload && typeof payload === 'object' && !Array.isArray(payload))
    ? payload as { widgets?: unknown; groups?: unknown }
    : {}
  const widgets = Array.isArray(p.widgets) ? p.widgets : []
  const groups = Array.isArray(p.groups) ? p.groups : []
  const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback)
  const box = (b: Record<string, unknown>, group?: boolean): AssetBox => ({
    title: typeof b.title === 'string' ? b.title : null,
    fx: num(b.fx, 0),
    fy: num(b.fy, 0),
    fw: num(b.fw, 0.25),
    fh: num(b.fh, 0.25),
    ...(group ? { group: true } : {})
  })
  return {
    widgetCount: widgets.length,
    groupCount: groups.length,
    boxes: [
      ...widgets
        .filter((w): w is Record<string, unknown> => !!w && typeof w === 'object' && !('groupRef' in w && w.groupRef))
        .map((w) => box(w)),
      ...groups
        .filter((g): g is Record<string, unknown> => !!g && typeof g === 'object')
        .map((g) => box(g, true))
    ]
  }
}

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

  // `select('*')` means every column added to `profiles` later ships from here by
  // default, and this endpoint answers ANONYMOUS callers (profiles' RLS grant is
  // to `authenticated` only, so PostgREST would not) as well as baking the JSON
  // into the SSR'd /<username> HTML. Scrub the columns that are account state
  // rather than profile content:
  //
  //   payout_wallet / marketplace_terms_*  the seller's Solana address plus the
  //     signature over the seller terms. A buyer needs the address at checkout,
  //     which is a different request — publishing it on every profile view ties a
  //     pseudonymous handle to an on-chain identity whose balance and history
  //     anyone can read.
  //   country_code  the app gates this on show_country_on_posts everywhere it is
  //     RENDERED (five call sites), but the raw value rode along in the payload
  //     regardless, so "don't show my country" was a UI setting rather than a
  //     privacy one. Honour the flag at the source.
  profile.payout_wallet = null
  profile.marketplace_terms_wallet = null
  profile.marketplace_terms_signature = null
  profile.marketplace_terms_signed_at = null
  profile.marketplace_terms_version = null
  if (!profile.show_country_on_posts) profile.country_code = null

  // Service role bypasses RLS: this anonymous snapshot only ships public
  // posts. Signed-in viewers see restricted tiers through the RLS-filtered
  // client queries (profile_activity RPC / direct selects).
  const { data: posts, error: postsError } = await client
    .from('profile_posts')
    .select('id, profile_id, body, kind, artifact, visibility, like_count, comment_count, install_count, view_count, pinned_at, created_at, updated_at')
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

  // Explicitly shared dashboards (0092): every row is public by construction
  // (sharing is the row's existence), so no visibility filter is needed — but
  // the snapshot ships the wireframe summary only, never the payload code.
  const { data: sharedRows, error: sharedError } = await client
    .from('shared_screens')
    .select('id, slug, title, payload, updated_at')
    .eq('profile_id', profile.id)
    .order('created_at', { ascending: true })
  if (sharedError) {
    console.error('[nexow] public profile shared screens lookup failed', sharedError)
    throw createError({ statusCode: 500, statusMessage: 'Could not load shared screens' })
  }

  // Social counts: three head-only reads, so the hero SSRs the real numbers
  // instead of placeholder zeros. Posts are counted (not `rows.length`) because
  // the feed above is capped at 50. Service role bypasses RLS — count the public
  // posts only, the same tier this snapshot ships.
  const [postCount, followerCount, followingCount] = await Promise.all([
    client.from('profile_posts').select('id', { count: 'exact', head: true })
      .eq('profile_id', profile.id).eq('visibility', 'public'),
    client.from('profile_follows').select('follower_id', { count: 'exact', head: true })
      .eq('following_id', profile.id),
    client.from('profile_follows').select('follower_id', { count: 'exact', head: true })
      .eq('follower_id', profile.id)
  ])

  const sharedScreens: PublicSharedScreenSummary[] = (sharedRows ?? []).map((row) => {
    const { boxes, widgetCount, groupCount } = sharedScreenBoxes(row.payload)
    return {
      id: row.id,
      slug: row.slug,
      title: row.title,
      widgetCount,
      groupCount,
      updatedAt: row.updated_at,
      boxes
    }
  })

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
    sharedScreens,
    // Public tier. The client re-reads these under RLS once it knows the viewer
    // (own private posts count too), so these are the signed-out numbers.
    counts: {
      posts: postCount.count ?? rows.length,
      followers: followerCount.count ?? 0,
      following: followingCount.count ?? 0
    }
  }
})
