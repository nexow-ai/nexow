// Full-text post search over the search_posts RPC. Debounced on the query ref;
// rows share the community_feed shape so results render through the same
// CommunityFeed/CommunityPostCard components (likes/follows included).

import { computed, ref, watch } from 'vue'
import type { Database } from '~/types/database.types'
import type { CommunityFeedItem, ProfileFeedMedia } from '~/types/profileFeed'
import { parseWidgetArtifact } from '~/utils/community/widgetArtifact'

const DEBOUNCE_MS = 300
const LIMIT = 30
const MIN_CHARS = 2

export function useCommunitySearch() {
  const supabase = useSupabaseClient<Database>()

  const query = ref('')
  const results = ref<CommunityFeedItem[]>([])
  const loading = ref(false)
  /** True once the query is long enough to drive the results view. */
  const active = computed(() => query.value.trim().length >= MIN_CHARS)
  let timer: ReturnType<typeof setTimeout> | null = null
  let seq = 0

  async function search(text: string) {
    const current = ++seq
    loading.value = true
    try {
      const { data, error } = await supabase.rpc('search_posts', { p_query: text, p_limit: LIMIT })
      if (current !== seq) return
      if (error) {
        results.value = []
        return
      }
      results.value = (data ?? []).map((row) => ({
        ...row,
        media: Array.isArray(row.media) ? (row.media as unknown as ProfileFeedMedia[]) : [],
        artifact: parseWidgetArtifact(row.artifact)
      }))
    } finally {
      if (current === seq) loading.value = false
    }
  }

  watch(query, (value) => {
    if (timer) clearTimeout(timer)
    const text = value.trim()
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
