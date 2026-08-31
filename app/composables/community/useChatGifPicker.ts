// Debounced KLIPY search for the shared emoji picker's GIF, sticker, and meme
// tabs, proxied through /api/community/chat/gifs (platform-held key, never
// reaches the client — see server/utils/klipyAccess). Trending shows before typing.

import { ref } from 'vue'

export type ChatGifKind = 'gif' | 'sticker' | 'meme'

export interface ChatGifResult {
  id: string
  previewUrl: string
  fullUrl: string
  width: number
  height: number
}

interface GifSearchResponse {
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
  let kind: ChatGifKind = 'gif'

  async function fetchPage(q: string, pos: string | null): Promise<GifSearchResponse | null> {
    const seq = ++requestSeq
    const params = new URLSearchParams()
    if (q) params.set('q', q)
    if (pos) params.set('pos', pos)
    if (kind !== 'gif') params.set('kind', kind)
    try {
      const data = await $fetch<GifSearchResponse>(`/api/community/chat/gifs?${params.toString()}`)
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

  function setKind(next: ChatGifKind): void {
    if (next === kind) return
    kind = next
    results.value = []
    cursor = null
    hasMore.value = false
    error.value = null
  }

  /** Debounced as-you-type search; empty query loads trending. */
  function search(q: string, nextKind: ChatGifKind = kind): void {
    setKind(nextKind)
    query.value = q
    if (debounceTimer) clearTimeout(debounceTimer)
    debounceTimer = setTimeout(() => { void runSearch(q.trim()) }, DEBOUNCE_MS)
  }

  /** Load trending immediately — call once when the GIF/sticker tab opens. */
  async function loadTrending(nextKind: ChatGifKind = 'gif'): Promise<void> {
    if (debounceTimer) clearTimeout(debounceTimer)
    setKind(nextKind)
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
