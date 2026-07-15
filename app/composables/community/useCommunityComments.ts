// Comment thread for one post. Loads comments (oldest-first) joined to their
// authors, supports parent replies / delete of your own, and stays live over Realtime. The
// post's comment_count is maintained by the DB trigger and reconciled through the
// feed's profile_posts subscription — not here.

import { onBeforeUnmount, ref } from 'vue'
import type { Database } from '~/types/database.types'
import type { CommentAuthor, CommunityComment } from '~/types/profileFeed'

let channelSeq = 0

export function useCommunityComments(postId: string) {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()

  const comments = ref<CommunityComment[]>([])
  const loading = ref(false)
  const posting = ref(false)

  let channel: ReturnType<typeof supabase.channel> | null = null
  let reloading = false

  async function fetchAuthors(ids: string[]): Promise<Map<string, CommentAuthor>> {
    const byId = new Map<string, CommentAuthor>()
    const unique = [...new Set(ids)]
    if (!unique.length) return byId
    const { data } = await supabase
      .from('profiles')
      .select('id, username, display_name, avatar_url')
      .in('id', unique)
    for (const row of data ?? []) {
      byId.set(row.id, { username: row.username, display_name: row.display_name, avatar_url: row.avatar_url })
    }
    return byId
  }

  async function load(): Promise<void> {
    loading.value = true
    try {
      const { data, error } = await supabase
        .from('profile_post_comments')
        .select('*')
        .eq('post_id', postId)
        .order('created_at', { ascending: true })
        .limit(200)
      if (error) return
      const rows = data ?? []
      const authors = await fetchAuthors(rows.map((row) => row.profile_id))
      comments.value = rows.map((row) => ({ ...row, author: authors.get(row.profile_id) ?? null }))
    } finally {
      loading.value = false
    }
  }

  async function reload(): Promise<void> {
    if (reloading) return
    reloading = true
    try {
      await load()
    } finally {
      reloading = false
    }
  }

  /** Add a comment. Returns an i18n error code, or {} on success. */
  async function add(text: string, parentId: string | null = null): Promise<{ error?: string }> {
    const uid = auth.userId.value
    if (!uid) return { error: 'notSignedIn' }
    const body = text.trim()
    if (!body) return { error: 'empty' }
    posting.value = true
    try {
      const { error } = await supabase
        .from('profile_post_comments')
        .insert({ post_id: postId, profile_id: uid, parent_id: parentId, body })
      if (error) return { error: 'failed' }
      await reload()
      return {}
    } finally {
      posting.value = false
    }
  }

  async function remove(comment: CommunityComment): Promise<{ error?: string }> {
    const { error } = await supabase.from('profile_post_comments').delete().eq('id', comment.id)
    if (error) return { error: 'failed' }
    comments.value = comments.value.filter((c) => c.id !== comment.id)
    return {}
  }

  function stopRealtime() {
    if (!channel) return
    void supabase.removeChannel(channel)
    channel = null
  }

  function startRealtime() {
    if (!import.meta.client) return
    stopRealtime()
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
          void reload()
        }
      )
      .subscribe()
  }

  onBeforeUnmount(stopRealtime)

  return { comments, loading, posting, load, add, remove, startRealtime, stopRealtime }
}
