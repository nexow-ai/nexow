import { onBeforeUnmount, ref } from 'vue'
import { PROFILE_PUBLIC_COLUMNS } from '~/account/profileColumns'
import { asPostVisibility } from '~/utils/community/postVisibility'
import type { Database } from '~/types/database.types'
import type { ProfileFeedMedia, ProfileFeedPost, ProfileFeedPostRow, PublicProfile } from '~/types/profileFeed'
import { usePostVideoPosters, withinPosterWait } from '~/composables/community/usePostVideoPosters'

type MediaKind = ProfileFeedMedia['media_type']

function message(error: { message?: string } | null | undefined, fallback: string): string {
  return error?.message?.trim() || fallback
}

function sortPosts(rows: ProfileFeedPost[]): ProfileFeedPost[] {
  return [...rows].sort((a, b) => {
    const ap = a.pinned_at ? Date.parse(a.pinned_at) : 0
    const bp = b.pinned_at ? Date.parse(b.pinned_at) : 0
    if (ap !== bp) return bp - ap
    return Date.parse(b.created_at) - Date.parse(a.created_at)
  })
}

function sortMedia(rows: ProfileFeedMedia[]): ProfileFeedMedia[] {
  return [...rows].sort((a, b) => a.position - b.position)
}

function toPost(row: ProfileFeedPostRow, media: ProfileFeedMedia[]): ProfileFeedPost {
  return {
    id: row.id,
    profile_id: row.profile_id,
    body: row.body,
    kind: row.kind,
    artifact: row.artifact,
    visibility: row.visibility,
    like_count: row.like_count,
    comment_count: row.comment_count,
    install_count: row.install_count,
    view_count: row.view_count,
    pinned_at: row.pinned_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
    media: sortMedia(media)
  }
}

type PostgrestError = { message?: string } | null

async function fetchPostsForProfile(
  supabase: ReturnType<typeof useSupabaseClient<Database>>,
  profileId: string
): Promise<ProfileFeedPostRow[]> {
  const result = await supabase
    .from('profile_posts')
    .select('id, profile_id, body, kind, artifact, like_count, comment_count, install_count, view_count, pinned_at, created_at, updated_at')
    .eq('profile_id', profileId)
    .order('pinned_at', { ascending: false, nullsFirst: false })
    .order('created_at', { ascending: false })
    .limit(50)
  const { data, error: err } = result as unknown as { data: ProfileFeedPostRow[] | null; error: PostgrestError }
  if (err) throw new Error(message(err, 'Could not load feed'))
  return data ?? []
}

async function fetchPostById(
  supabase: ReturnType<typeof useSupabaseClient<Database>>,
  postId: string
): Promise<ProfileFeedPostRow | null> {
  const result = await supabase
    .from('profile_posts')
    .select('id, profile_id, body, kind, artifact, like_count, comment_count, install_count, view_count, pinned_at, created_at, updated_at')
    .eq('id', postId)
    .maybeSingle()
  const { data, error: err } = result as unknown as { data: ProfileFeedPostRow | null; error: PostgrestError }
  if (err) return null
  return data
}

function mediaKind(file: File): MediaKind | null {
  if (file.type.startsWith('image/')) return 'image'
  if (file.type.startsWith('video/')) return 'video'
  return null
}

export function useProfileFeed() {
  const supabase = useSupabaseClient<Database>()
  const posters = usePostVideoPosters()

  const profile = ref<PublicProfile | null>(null)
  const posts = ref<ProfileFeedPost[]>([])
  const loading = ref(false)
  const posting = ref(false)
  const error = ref<string | null>(null)
  const live = ref(false)
  let channel: ReturnType<typeof supabase.channel> | null = null

  async function loadPostMedia(postIds: string[]): Promise<Map<string, ProfileFeedMedia[]>> {
    const byPost = new Map<string, ProfileFeedMedia[]>()
    if (!postIds.length) return byPost
    const { data, error: err } = await supabase
      .from('profile_post_media')
      .select('*')
      .in('post_id', postIds)
      .order('position', { ascending: true })
    if (err) throw new Error(message(err, 'Could not load feed media'))
    for (const row of (data ?? []) as ProfileFeedMedia[]) {
      const list = byPost.get(row.post_id) ?? []
      list.push(row)
      byPost.set(row.post_id, list)
    }
    return byPost
  }

  async function loadPosts(profileId: string): Promise<void> {
    const rows = await fetchPostsForProfile(supabase, profileId)
    const media = await loadPostMedia(rows.map((row) => row.id))
    const next: ProfileFeedPost[] = []
    for (const row of rows) next.push(toPost(row, media.get(row.id) ?? []))
    posts.value = next
  }

  async function reloadPost(postId: string): Promise<void> {
    const data = await fetchPostById(supabase, postId)
    if (!data) return
    const media = await loadPostMedia([postId])
    const next = toPost(data, media.get(postId) ?? [])
    const index = posts.value.findIndex((post) => post.id === postId)
    const merged = index === -1
      ? [next, ...posts.value]
      : posts.value.map((post) => post.id === postId ? next : post)
    posts.value = sortPosts(merged)
  }

  function stopRealtime() {
    if (!channel) return
    void supabase.removeChannel(channel)
    channel = null
    live.value = false
  }

  function startRealtime(profileId: string) {
    if (!import.meta.client) return
    stopRealtime()
    channel = supabase
      .channel(`profile-feed:${profileId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'profile_posts', filter: `profile_id=eq.${profileId}` },
        (payload) => {
          const oldRow = payload.old as Partial<ProfileFeedPostRow>
          const newRow = payload.new as ProfileFeedPostRow
          if (payload.eventType === 'DELETE') {
            posts.value = posts.value.filter((post) => post.id !== oldRow.id)
            return
          }
          void reloadPost(newRow.id)
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'profile_post_media', filter: `profile_id=eq.${profileId}` },
        (payload) => {
          const row = (payload.new ?? payload.old) as Partial<ProfileFeedMedia>
          if (row.post_id) void reloadPost(row.post_id)
        }
      )
      .subscribe((status) => {
        live.value = status === 'SUBSCRIBED'
      })
  }

  /** Patch profile metadata in place (avatar, banner, bio, theme, ...) without
   *  touching posts or the realtime subscription — used when a live `profiles`
   *  UPDATE arrives for the profile already being shown. */
  function patchProfile(next: PublicProfile) {
    profile.value = { ...(profile.value ?? {} as PublicProfile), ...next }
  }

  function setInitialProfile(target: PublicProfile | null, initialPosts: ProfileFeedPost[] = []) {
    profile.value = target
    posts.value = sortPosts(initialPosts.map((post) => ({
      ...post,
      media: sortMedia(post.media ?? [])
    })))
    error.value = null
    if (target && import.meta.client) startRealtime(target.id)
    else stopRealtime()
  }

  async function loadByUsername(username: string): Promise<void> {
    loading.value = true
    error.value = null
    try {
      const handle = username.replace(/^@/, '').trim().toLowerCase()
      const { data, error: err } = await supabase
        .from('profiles')
        .select(PROFILE_PUBLIC_COLUMNS)
        .eq('username', handle)
        .maybeSingle()
      if (err) throw new Error(message(err, 'Could not load profile'))
      profile.value = data ?? null
      posts.value = []
      if (data) {
        await loadPosts(data.id)
        startRealtime(data.id)
      } else {
        stopRealtime()
      }
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e)
    } finally {
      loading.value = false
    }
  }

  async function loadProfile(target: PublicProfile): Promise<void> {
    loading.value = true
    error.value = null
    try {
      profile.value = target
      await loadPosts(target.id)
      startRealtime(target.id)
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e)
    } finally {
      loading.value = false
    }
  }

  async function createPost(body: string, files: File[] = []): Promise<{ error?: string }> {
    const owner = profile.value
    if (!owner) return { error: 'Profile not loaded' }
    const text = body.trim()
    const mediaFiles = files.slice(0, 8)
    if (!text && !mediaFiles.length) return { error: 'Write something or add media first.' }

    const mediaKinds = mediaFiles.map(mediaKind)
    if (mediaKinds.some((kind) => !kind)) return { error: 'Only image and video files are supported.' }

    posting.value = true
    try {
      const { data: post, error: postErr } = await supabase
        .from('profile_posts')
        .insert({
          profile_id: owner.id,
          body: text || null,
          // Account-level default; the Community composer's picker can still
          // override per post.
          visibility: asPostVisibility(owner.default_post_visibility)
        })
        .select()
        .single()
      if (postErr || !post) return { error: message(postErr, 'Could not create post') }

      const mediaRows: Database['public']['Tables']['profile_post_media']['Insert'][] = []
      const sources = new Map<string, Blob>()
      for (const [index, file] of mediaFiles.entries()) {
        const kind = mediaKinds[index]!
        const ext = (file.name.split('.').pop() || kind).toLowerCase().replace(/[^a-z0-9]/g, '') || kind
        const path = `${owner.id}/${post.id}/${index}-${Date.now()}.${ext}`
        const { error: uploadErr } = await supabase.storage
          .from('profile-posts')
          .upload(path, file, { cacheControl: '3600', contentType: file.type || undefined })
        if (uploadErr) return { error: message(uploadErr, 'Could not upload media') }
        const { data } = supabase.storage.from('profile-posts').getPublicUrl(path)
        sources.set(path, file)
        mediaRows.push({
          post_id: post.id,
          profile_id: owner.id,
          url: data.publicUrl,
          storage_path: path,
          media_type: kind,
          position: index
        })
      }

      if (mediaRows.length) {
        const { data: inserted, error: mediaErr } = await supabase
          .from('profile_post_media')
          .insert(mediaRows)
          .select('id, storage_path, media_type')
        if (mediaErr) return { error: message(mediaErr, 'Could not attach media') }
        // Each video's still, read from the picked file, before the reload below.
        await withinPosterWait(posters.attachPosters(inserted ?? [], sources))
      }

      await reloadPost(post.id)
      return {}
    } finally {
      posting.value = false
    }
  }

  async function setPinned(post: ProfileFeedPost, pinned: boolean): Promise<{ error?: string }> {
    const { error: err } = await supabase.rpc('set_post_pinned', {
      p_post_id: post.id,
      p_pinned: pinned
    })
    if (err) return { error: message(err, 'Could not update pin') }
    // Reflect immediately; realtime UPDATE will reconcile too.
    post.pinned_at = pinned ? new Date().toISOString() : null
    posts.value = sortPosts(posts.value)
    return {}
  }

  async function deletePost(post: ProfileFeedPost): Promise<{ error?: string }> {
    const paths = post.media.map((item) => item.storage_path).filter(Boolean)
    const { error: err } = await supabase.from('profile_posts').delete().eq('id', post.id)
    if (err) return { error: message(err, 'Could not delete post') }
    posts.value = posts.value.filter((item) => item.id !== post.id)
    if (paths.length) void supabase.storage.from('profile-posts').remove(paths)
    return {}
  }

  onBeforeUnmount(stopRealtime)

  return {
    profile,
    posts,
    loading,
    posting,
    error,
    live,
    loadByUsername,
    loadProfile,
    setInitialProfile,
    patchProfile,
    startRealtime,
    createPost,
    setPinned,
    deletePost,
    stopRealtime
  }
}
