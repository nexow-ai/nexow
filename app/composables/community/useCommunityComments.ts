// Comment thread for one post. Loads the NEWEST window first (keyset-paginated
// — "show earlier" walks back), displayed oldest-first, joined to authors, and
// stays live over Realtime: new comments always land in the newest window, so a
// reload of that window catches them regardless of how far back the viewer has
// paged. The post's comment_count is maintained by the DB trigger and reconciled
// through the feed's profile_posts subscription — not here.
// The tree builder roots comments whose parent is outside the loaded window.

import { onBeforeUnmount, ref, watch } from 'vue'
import { isPostEditable } from '~/utils/postEditWindow'
import type { Database } from '~/types/database.types'
import type { CommentAuthor, CommunityComment } from '~/types/profileFeed'
import { useCommunityLive } from '~/composables/community/useCommunityLive'
import { createCommentMediaUpload, CommentUploadError } from './commentMediaUpload'
import { COMMENT_MEDIA_BUCKET, parseCommentMedia, validateCommentMediaFiles, type AddCommentOptions, type CommentMediaAttachment } from '~/utils/community/commentMedia'

const PAGE_SIZE = 50

let channelSeq = 0

export function useCommunityComments(postId: string) {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()
  const live = useCommunityLive()
  let offLive: (() => void) | null = null

  const comments = ref<CommunityComment[]>([])
  const loading = ref(false)
  const loadingEarlier = ref(false)
  /** Older comments exist beyond the loaded window. */
  const hasEarlier = ref(false)
  const posting = ref(false)

  let channel: ReturnType<typeof supabase.channel> | null = null
  let reloading = false

  // Comment ids the viewer likes. Kept beside the rows rather than on them so a
  // refetch (which rebuilds every row from the DB, and the DB stores only the
  // aggregate count) can restore each flag without a second round trip.
  const likedIds = new Set<string>()
  const uploads = createCommentMediaUpload(supabase)
  const uncertain = new Set<string>()
  let accountEpoch = 0
  const stopIdentity = watch(auth.userId, () => {
    ++accountEpoch
    comments.value = []; likedIds.clear(); uploads.clear(); uncertain.clear(); posting.value = false
  }, { flush: 'sync' })

  async function hydrateMedia(rows: CommunityComment[]): Promise<void> {
    const paths = [...new Set(rows.flatMap(row => (row.mediaAttachments ?? []).map(item => item.storage_path)))]
    if (!paths.length) return
    let signed = new Map<string, string>()
    try {
      const { data, error } = await supabase.storage.from(COMMENT_MEDIA_BUCKET).createSignedUrls(paths, 3600)
      if (!error) signed = new Map((data ?? []).filter(item => item.path && item.signedUrl && !item.error).map(item => [item.path!, item.signedUrl!]))
    } catch { /* Keep every canonical descriptor and expose an explicit retry state. */ }
    for (const row of rows) {
      const attachments = row.mediaAttachments ?? []
      row.media = attachments.flatMap((item, position) => {
        const url = signed.get(item.storage_path)
        return url ? [{ id: item.id, post_id: row.post_id, profile_id: row.profile_id, url,
          storage_path: item.storage_path, media_type: item.media_type, position, created_at: row.created_at }] : []
      })
      row.mediaError = row.media.length !== attachments.length
    }
  }

  async function refreshMedia(commentId: string): Promise<void> {
    const row = comments.value.find(comment => comment.id === commentId)
    if (!row) return
    const turn = accountEpoch, copy = { ...row }
    await hydrateMedia([copy])
    if (turn !== accountEpoch) return
    comments.value = comments.value.map(comment => comment.id === commentId ? { ...comment, media: copy.media, mediaError: copy.mediaError } : comment)
  }

  /** Refresh the viewer's like flags for exactly `ids` — both directions, so a
   *  like dropped from another tab clears here too. */
  async function syncViewerLikes(ids: string[]): Promise<void> {
    const turn = accountEpoch
    const uid = auth.userId.value
    if (!uid || !ids.length) return
    const { data, error } = await supabase
      .from('profile_post_comment_likes')
      .select('comment_id')
      .eq('profile_id', uid)
      .in('comment_id', ids)
    if (error || turn !== accountEpoch || auth.userId.value !== uid) return
    const liked = new Set((data ?? []).map((row) => row.comment_id))
    for (const id of ids) {
      if (liked.has(id)) likedIds.add(id)
      else likedIds.delete(id)
    }
  }

  async function fetchAuthors(ids: string[]): Promise<Map<string, CommentAuthor>> {
    const byId = new Map<string, CommentAuthor>()
    const unique = [...new Set(ids)]
    if (!unique.length) return byId
    const { data } = await supabase
      .from('profiles')
      .select('id, username, display_name, avatar_url, is_official')
      .in('id', unique)
    for (const row of data ?? []) {
      byId.set(row.id, {
        username: row.username,
        display_name: row.display_name,
        avatar_url: row.avatar_url,
        is_official: row.is_official === true
      })
    }
    return byId
  }

  /** One newest-first page, hydrated with authors, returned oldest-first. */
  async function fetchPage(before: string | null): Promise<CommunityComment[] | null> {
    const turn = accountEpoch
    let query = supabase
      .from('profile_post_comments')
      .select('*')
      .eq('post_id', postId)
      .order('created_at', { ascending: false })
      .limit(PAGE_SIZE)
    if (before) query = query.lt('created_at', before)
    const { data, error } = await query
    if (error) return null
    const rows = data ?? []
    const [authors] = await Promise.all([
      fetchAuthors(rows.map((row) => row.profile_id)),
      syncViewerLikes(rows.map((row) => row.id))
    ])
    if (turn !== accountEpoch) return null
    const page: CommunityComment[] = rows
      .map((row) => ({
        ...row,
        mediaAttachments: parseCommentMedia(row.media), media: [], mediaError: false,
        author: authors.get(row.profile_id) ?? null,
        liked_by_viewer: likedIds.has(row.id)
      }))
      .reverse()
    await hydrateMedia(page)
    return turn === accountEpoch ? page : null
  }

  async function load(): Promise<void> {
    loading.value = true
    try {
      const page = await fetchPage(null)
      if (!page) return
      comments.value = page
      hasEarlier.value = page.length === PAGE_SIZE
    } finally {
      loading.value = false
    }
  }

  /** Walk back one page from the oldest loaded comment. */
  async function loadEarlier(): Promise<void> {
    const oldest = comments.value[0]
    if (!oldest || loadingEarlier.value) return
    loadingEarlier.value = true
    try {
      const page = await fetchPage(oldest.created_at)
      if (!page) return
      comments.value = [...page, ...comments.value]
      hasEarlier.value = page.length === PAGE_SIZE
    } finally {
      loadingEarlier.value = false
    }
  }

  /** Refresh the newest window and merge into the loaded set (keeps pages the
   *  viewer already walked back to). */
  async function reload(): Promise<void> {
    if (reloading) return
    reloading = true
    try {
      const page = await fetchPage(null)
      if (!page) return
      const byId = new Map(comments.value.map((c) => [c.id, c]))
      for (const row of page) {
        byId.set(row.id, { ...row, author: row.author ?? byId.get(row.id)?.author ?? null })
      }
      comments.value = [...byId.values()].sort(
        (a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)
      )
    } finally {
      reloading = false
    }
  }

  /** Add a comment. Returns an i18n error code, or the new comment's id. */
  async function add(text: string, parentId: string | null = null, options?: AddCommentOptions): Promise<{ error?: string; id?: string }> {
    const uid = auth.userId.value
    if (!uid) return { error: 'notSignedIn' }
    const body = text.trim()
    const files = options?.files ?? [], commentId = options?.commentId?.toLowerCase()
    if (!body && !files.length) return { error: 'empty' }
    if (posting.value || body.length > 1000 || (files.length && !commentId) || (commentId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(commentId))) return { error: 'failed' }
    const invalid = validateCommentMediaFiles(files)
    if (invalid) return { error: invalid }
    const turn = accountEpoch
    const assertCurrent = () => { if (turn !== accountEpoch || auth.userId.value !== uid) throw new Error('The comment account changed') }
    const readExisting = async () => {
      const result = await supabase.from('profile_post_comments').select('id, post_id, profile_id, parent_id, body, media').eq('id', commentId!).maybeSingle()
      assertCurrent()
      return result
    }
    const matches = (row: { post_id: string; profile_id: string; parent_id: string | null; body: string; media?: unknown }, media: CommentMediaAttachment[] | null) => {
      const identity = (items: CommentMediaAttachment[]) => items.map(item => [item.id, item.storage_path, item.media_type, item.mime_type, item.size_bytes, item.width ?? null, item.height ?? null, item.duration ?? null])
      return row.profile_id === uid && row.post_id === postId && row.parent_id === parentId && row.body === body
        && media !== null && JSON.stringify(identity(parseCommentMedia(row.media))) === JSON.stringify(identity(media))
    }
    const acknowledge = async (row: { id: string; post_id: string; profile_id: string; parent_id: string | null; body: string; media?: unknown }, media: CommentMediaAttachment[] | null) => {
      if (row.profile_id !== uid || row.post_id !== postId) return { error: 'failed' }
      const same = matches(row, media)
      uncertain.delete(row.id)
      await uploads.finish(uid, postId, row.id, parseCommentMedia(row.media).map(item => item.storage_path), assertCurrent)
      await reload()
      return same ? { id: row.id } : { error: 'alreadySent', id: row.id }
    }
    let insertAttempted = false
    posting.value = true
    try {
      if (commentId) {
        const existing = await readExisting()
        if (existing.error) return { error: 'failed' }
        if (existing.data) return await acknowledge(existing.data, uploads.expected(uid, postId, commentId, files))
      }
      const media = files.length ? await uploads.upload(uid, postId, commentId!, files, assertCurrent, options?.onProgress) : []
      assertCurrent()
      insertAttempted = true
      const { data, error } = await supabase
        .from('profile_post_comments')
        .insert({ ...(commentId ? { id: commentId } : {}), post_id: postId, profile_id: uid, parent_id: parentId, body,
          ...(media.length ? { media: media as unknown as Database['public']['Tables']['profile_post_comments']['Insert']['media'] } : {}) })
        .select('id')
        .single()
      assertCurrent()
      if (error) {
        if (commentId) {
          const verified = await readExisting().catch(() => null)
          if (verified?.data) return await acknowledge(verified.data, media)
          const code = error.code ?? ''
          const definitive = !!code && !['23505', '57014'].includes(code) && (/^(22|23|42|P0001)/.test(code))
          if (!definitive || verified?.error) uncertain.add(commentId)
          if (definitive && !uncertain.has(commentId) && verified && !verified.error) await uploads.finish(uid, postId, commentId, [], assertCurrent)
        }
        return { error: 'failed' }
      }
      if (commentId) {
        uncertain.delete(commentId)
        await uploads.finish(uid, postId, commentId, media.map(item => item.storage_path), assertCurrent)
      }
      await reload()
      return { id: data?.id }
    } catch (error) {
      if (commentId && insertAttempted && !(error instanceof CommentUploadError)) uncertain.add(commentId)
      return { error: error instanceof CommentUploadError ? error.code : 'failed' }
    } finally {
      if (turn === accountEpoch) posting.value = false
    }
  }

  /** Edit an owned comment. Shares the posts' 1-hour edit window (RLS enforces
   *  the same bound server-side). Returns an i18n error code, or {} on success. */
  async function edit(comment: CommunityComment, text: string): Promise<{ error?: string }> {
    const body = text.trim()
    // A widget comment (0174) may be the widget alone.
    if (!body && !comment.artifact && !comment.mediaAttachments?.length && !comment.media?.length) return { error: 'empty' }
    if (!isPostEditable(comment.created_at)) return { error: 'expired' }
    const updatedAt = new Date().toISOString()
    const { error } = await supabase
      .from('profile_post_comments')
      .update({ body, updated_at: updatedAt })
      .eq('id', comment.id)
    if (error) return { error: 'failed' }
    comments.value = comments.value.map((c) =>
      c.id === comment.id ? { ...c, body, updated_at: updatedAt } : c
    )
    return {}
  }

  /** Flip the like flag + count on the row the thread renders from. The tree the
   *  view builds spreads these rows into copies, so the source list is what has
   *  to move — mutating the object the caller was handed would paint nothing. */
  function applyLike(commentId: string, liked: boolean): void {
    const row = comments.value.find((c) => c.id === commentId)
    if (!row || row.liked_by_viewer === liked) return
    row.liked_by_viewer = liked
    row.like_count = Math.max(0, row.like_count + (liked ? 1 : -1))
    if (liked) likedIds.add(commentId)
    else likedIds.delete(commentId)
  }

  /** Like / unlike a comment. Optimistic, rolled back if the write fails. The
   *  authoritative count lands moments later over Realtime (DB trigger). */
  async function toggleLike(comment: CommunityComment): Promise<{ error?: string }> {
    const uid = auth.userId.value
    if (!uid) return { error: 'notSignedIn' }
    const liked = comment.liked_by_viewer
    applyLike(comment.id, !liked)
    const { error } = liked
      ? await supabase
          .from('profile_post_comment_likes')
          .delete()
          .eq('comment_id', comment.id)
          .eq('profile_id', uid)
      : await supabase
          .from('profile_post_comment_likes')
          .insert({ comment_id: comment.id, profile_id: uid })
    if (error) {
      applyLike(comment.id, liked)
      return { error: 'failed' }
    }
    return {}
  }

  async function remove(comment: CommunityComment): Promise<{ error?: string }> {
    const uid = auth.userId.value, turn = accountEpoch
    if (!uid || comment.profile_id !== uid) return { error: 'failed' }
    const { data, error } = await supabase.from('profile_post_comments').delete().eq('id', comment.id).eq('profile_id', uid).select('id').maybeSingle()
    if (error || !data || turn !== accountEpoch) return { error: 'failed' }
    const paths = (comment.mediaAttachments ?? []).map(item => item.storage_path)
    if (paths.length) {
      try { await supabase.storage.from(COMMENT_MEDIA_BUCKET).remove(paths) } catch { /* Private orphan cleanup can be retried; the comment is already gone. */ }
      if (turn !== accountEpoch) return { error: 'failed' }
    }
    removeSubtree(comment.id)
    return {}
  }

  /** Drop a comment and every reply under it (parent_id cascades server-side). */
  function removeSubtree(rootId: string) {
    const doomed = new Set([rootId])
    let grew = true
    while (grew) {
      grew = false
      for (const c of comments.value) {
        if (c.parent_id && doomed.has(c.parent_id) && !doomed.has(c.id)) {
          doomed.add(c.id)
          grew = true
        }
      }
    }
    if (comments.value.some((c) => doomed.has(c.id))) {
      comments.value = comments.value.filter((c) => !doomed.has(c.id))
    }
  }

  function stopRealtime() {
    offLive?.()
    offLive = null
    if (!channel) return
    void supabase.removeChannel(channel)
    channel = null
  }

  function startRealtime() {
    if (!import.meta.client) return
    stopRealtime()
    // Someone else's deletion never reaches the postgres_changes channel (a DELETE
    // payload carries only the primary key, so the post_id filter can't match it).
    // The live stream names the deleted comment instead.
    offLive = live.onActivity(postId, (event) => {
      if (event.type === 'uncomment' && event.commentId) removeSubtree(event.commentId)
    })
    channel = supabase
      .channel(`community-comments-${postId}-${++channelSeq}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'profile_post_comments', filter: `post_id=eq.${postId}` },
        (payload) => {
          if (payload.eventType === 'DELETE') {
            const id = (payload.old as { id?: string }).id
            if (id) comments.value = comments.value.filter((c) => c.id !== id)
            return
          }
          // An UPDATE to a row already on screen is patched in place: every like
          // bumps the denormalized count through this channel, and refetching the
          // whole window (plus its authors) for each one would be a lot of noise
          // for one integer. It also keeps the hydrated author and the viewer's
          // own like flag, neither of which the payload carries.
          if (payload.eventType === 'UPDATE') {
            const row = payload.new as { id?: string, body?: string, like_count?: number, updated_at?: string }
            const known = row.id ? comments.value.find((c) => c.id === row.id) : undefined
            if (known) {
              if (typeof row.like_count === 'number') known.like_count = row.like_count
              if (typeof row.body === 'string') known.body = row.body
              if (typeof row.updated_at === 'string') known.updated_at = row.updated_at
              return
            }
          }
          void reload()
        }
      )
      .subscribe()
  }

  onBeforeUnmount(() => { stopRealtime(); stopIdentity(); uploads.clear() })

  return {
    comments,
    loading,
    loadingEarlier,
    hasEarlier,
    posting,
    load,
    loadEarlier,
    refreshMedia,
    add,
    edit,
    remove,
    toggleLike,
    startRealtime,
    stopRealtime
  }
}
