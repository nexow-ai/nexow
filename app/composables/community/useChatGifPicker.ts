// Debounced Tenor search for Community Chat's GIF/sticker picker, proxied
// through /api/community/chat/gifs (platform-held key, never reaches the
// client — see server/utils/tenorAccess). Trending shows before typing.

import { ref } from 'vue'

export interface ChatGifResult {
  id: string
  previewUrl: string
  fullUrl: string
  width: number
  height: number
}

interface TenorSearchResponse {
  next: string | null
  results: ChatGifResult[]
}

const DEBOUNCE_MS = 350

export function useChatGifPicker() {
  const results = ref<ChatGifResult[]>([])
  const loading = ref(false)
  const loadingMore = ref(false)
  const hasMore = ref(false)
  const error = ref<string | null>(null)
  const query = ref('')

  let cursor: string | null = null
  let debounceTimer: ReturnType<typeof setTimeout> | null = null
  let requestSeq = 0

  async function fetchPage(q: string, pos: string | null): Promise<TenorSearchResponse | null> {
    const seq = ++requestSeq
    const params = new URLSearchParams()
    if (q) params.set('q', q)
    if (pos) params.set('pos', pos)
    try {
      const data = await $fetch<TenorSearchResponse>(`/api/community/chat/gifs?${params.toString()}`)
      return seq === requestSeq ? data : null
    } catch {
      if (seq === requestSeq) error.value = 'failed'
      return null
    }
  }

  async function runSearch(q: string): Promise<void> {
    loading.value = true
    error.value = null
    try {
      const data = await fetchPage(q, null)
      if (!data) return
      results.value = data.results
      cursor = data.next
      hasMore.value = cursor !== null
    } finally {
      loading.value = false
    }
  }

  /** Debounced as-you-type search; empty query loads trending. */
  function search(q: string): void {
    query.value = q
    if (debounceTimer) clearTimeout(debounceTimer)
    debounceTimer = setTimeout(() => { void runSearch(q.trim()) }, DEBOUNCE_MS)
  }

  /** Load trending immediately — call once when the picker opens. */
  async function loadTrending(): Promise<void> {
    query.value = ''
    await runSearch('')
  }

  async function loadMore(): Promise<void> {
    if (loadingMore.value || !hasMore.value || !cursor) return
    loadingMore.value = true
    try {
      const data = await fetchPage(query.value.trim(), cursor)
      if (!data) return
      results.value = [...results.value, ...data.results]
      cursor = data.next
      hasMore.value = cursor !== null
    } finally {
      loadingMore.value = false
    }
  }

  return { results, loading, loadingMore, hasMore, error, query, search, loadTrending, loadMore }
}
