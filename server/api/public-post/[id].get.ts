import { serverSupabaseServiceRole } from '#supabase/server'
import { scrubPublicProfile } from '../../utils/publicProfile'
import type { Database } from '~/types/database.types'
import type { PublicPostSnapshot } from '~/types/profileFeed'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export default defineEventHandler(async (event): Promise<PublicPostSnapshot> => {
  const id = String(getRouterParam(event, 'id') ?? '').trim().toLowerCase()
  if (!UUID_RE.test(id)) {
    throw createError({ statusCode: 404, statusMessage: 'Post not found' })
  }

  const client = serverSupabaseServiceRole<Database>(event)
  // Service role bypasses RLS: this anonymous snapshot must only ever serve
  // public posts. Restricted tiers resolve client-side through RLS instead.
  const { data: post, error: postError } = await client
    .from('profile_posts')
    .select('*')
    .eq('id', id)
    .eq('visibility', 'public')
    .maybeSingle()

  if (postError) {
    console.error('[nexow] public post lookup failed', postError)
    throw createError({ statusCode: 500, statusMessage: 'Could not load post' })
  }
  if (!post) return { post: null, author: null }

  const [{ data: author, error: authorError }, { data: media, error: mediaError }] = await Promise.all([
    client.from('profiles').select('*').eq('id', post.profile_id).maybeSingle(),
    client.from('profile_post_media').select('*').eq('post_id', post.id).order('position', { ascending: true })
  ])

  if (authorError || mediaError) {
    console.error('[nexow] public post hydrate failed', authorError ?? mediaError)
    throw createError({ statusCode: 500, statusMessage: 'Could not load post' })
  }

  return {
    post: {
      ...post,
      artifact: sanitizePostArtifact(post.kind, post.artifact),
      media: media ?? []
    },
    // Service role read the whole row, and this route answers anonymous callers —
    // so the author goes out through the same scrub the other public snapshots use.
    // Before it did, this was the one place a signed-out request could read a
    // seller's payout wallet.
    author: author ? scrubPublicProfile(author) : null
  }
})
