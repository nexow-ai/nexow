// Debounced search over one profile's posts — trigram-backed ILIKE on the
// body (same index as search_posts, 0045), scoped to the profile so it also
// reaches posts beyond the feed's loaded window. Rows are ProfileFeedPost-
// shaped (media hydrated) so results render through CommunityPostCard.

import { computed, ref, watch } from 'vue'
import type { Database } from '~/types/database.types'
import type { ProfileFeedMedia, ProfileFeedPost, ProfileFeedPostRow } from '~/types/profileFeed'

const DEBOUNCE_MS = 300
const LIMIT = 30
const MIN_CHARS = 2

/** Strip ILIKE/PostgREST metacharacters, mirroring search_posts' sanitizer. */
function sanitize(text: string): string {
  return text.replace(/[,()%_*\\]/g, ' ').replace(/\s+/g, ' ').trim()
}

export function useProfilePostSearch(profileId: () => string | null) {
  const supabase = useSupabaseClient<Database>()

  const query = ref('')
  const results = ref<ProfileFeedPost[]>([])
  const loading = ref(false)
  /** True once the query is long enough to drive the results view. */
  const active = computed(() => sanitize(query.value).length >= MIN_CHARS)
  let timer: ReturnType<typeof setTimeout> | null = null
  let seq = 0

  async function search(text: string) {
    const owner = profileId()
    if (!owner) return
    const current = ++seq
    loading.value = true
    try {
      const result = await supabase
        .from('profile_posts')
        .select('id, profile_id, body, kind, artifact, like_count, comment_count, install_count, view_count, pinned_at, created_at, updated_at')
        .eq('profile_id', owner)
        .ilike('body', `%${text}%`)
        .order('created_at', { ascending: false })
        .limit(LIMIT)
      if (current !== seq) return
      const rows = ((result as unknown as { data: ProfileFeedPostRow[] | null }).data) ?? []
      if ((result as unknown as { error: unknown }).error || !rows.length) {
        results.value = []
        return
      }
      const { data: mediaRows } = await supabase
        .from('profile_post_media')
        .select('*')
        .in('post_id', rows.map((row) => row.id))
        .order('position', { ascending: true })
      if (current !== seq) return
      const mediaByPost = new Map<string, ProfileFeedMedia[]>()
      for (const item of (mediaRows ?? []) as ProfileFeedMedia[]) {
        const list = mediaByPost.get(item.post_id) ?? []
        list.push(item)
        mediaByPost.set(item.post_id, list)
      }
      results.value = rows.map((row) => ({ ...row, media: mediaByPost.get(row.id) ?? [] }))
    } finally {
      if (current === seq) loading.value = false
    }
  }

  watch(query, (value) => {
    if (timer) clearTimeout(timer)
    const text = sanitize(value)
    if (text.length < MIN_CHARS) {
      seq++
      results.value = []
      loading.value = false
      return
    }
    timer = setTimeout(() => { void search(text) }, DEBOUNCE_MS)
  })

  function clear() {
    query.value = ''
  }

  return { query, results, loading, active, clear }
}
