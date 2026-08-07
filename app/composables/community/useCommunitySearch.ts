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
  const people = useCommunityPeople()

  const query = ref('')
  const results = ref<CommunityFeedItem[]>([])
  const postsLoading = ref(false)
  const loading = computed(() => postsLoading.value || people.loading.value)
  /** True once the query is long enough to drive the results view. */
  const active = computed(() => query.value.trim().length >= MIN_CHARS)
  let timer: ReturnType<typeof setTimeout> | null = null
  let seq = 0

  async function search(text: string) {
    const current = ++seq
    people.query.value = text
    postsLoading.value = true
    try {
      const [posts] = await Promise.all([
        supabase.rpc('search_posts', { p_query: text, p_limit: LIMIT }),
        people.search()
      ])
      if (current !== seq) return
      if (posts.error) {
        results.value = []
        return
      }
      results.value = (posts.data ?? []).map((row) => ({
        ...row,
        media: Array.isArray(row.media) ? (row.media as unknown as ProfileFeedMedia[]) : [],
        artifact: parseWidgetArtifact(row.artifact)
      }))
    } finally {
      if (current === seq) postsLoading.value = false
    }
  }

  watch(query, (value) => {
    if (timer) clearTimeout(timer)
    const text = value.trim()
    if (text.length < MIN_CHARS) {
      seq++
      results.value = []
      postsLoading.value = false
      people.query.value = ''
      void people.search()
      return
    }
    timer = setTimeout(() => { void search(text) }, DEBOUNCE_MS)
  })

  function clear() {
    query.value = ''
  }

  return {
    query,
    results,
    loading,
    active,
    clear,
    peopleResults: people.results,
    peopleLoading: people.loading,
    peopleSuggestions: people.suggestions,
    peopleSuggestionsLoading: people.suggestionsLoading,
    loadPeopleSuggestions: people.loadSuggestions,
    togglePersonFollow: people.toggleFollow
  }
}
