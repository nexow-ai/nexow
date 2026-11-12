// Discovery data for the Community surfaces: the posts trending over the last few
// days (`community_trending`) and the hashtags people are using (`community_trending_tags`),
// both from migration 0197.
//
// Cached module-wide for a minute so the panel, the /community page and the feed page
// share one fetch, and each half hides itself (`available = false`) when its RPC is
// missing — deploys ship before migrations, so PGRST202 is an expected answer.

import { shallowRef } from 'vue'
import type { Database } from '~/types/database.types'
import type { CommunityFeedItem, CommunityFeedRow } from '~/types/profileFeed'
import { communityRowToItem } from '~/composables/community/useCommunityFeed'

export interface TrendingTag {
  tag: string
  postCount: number
  lastUsedAt: string
}

const CACHE_MS = 60_000
const POSTS_LIMIT = 12
const TAGS_HOURS = 72
const TAGS_LIMIT = 12

const posts = shallowRef<CommunityFeedItem[]>([])
const tags = shallowRef<TrendingTag[]>([])
const postsAvailable = shallowRef(true)
const tagsAvailable = shallowRef(true)
const loading = shallowRef(false)

let loadedAt = 0
let inflight: Promise<void> | null = null

export function useCommunityTrending() {
  const supabase = useSupabaseClient<Database>()

  async function fetchPosts(): Promise<void> {
    try {
      const { data, error } = await supabase.rpc('community_trending', { p_limit: POSTS_LIMIT })
      if (error) {
        postsAvailable.value = false
        posts.value = []
        return
      }
      postsAvailable.value = true
      posts.value = ((data ?? []) as unknown as CommunityFeedRow[]).map(communityRowToItem)
    } catch {
      postsAvailable.value = false
    }
  }

  async function fetchTags(): Promise<void> {
    try {
      const { data, error } = await supabase.rpc('community_trending_tags', {
        p_hours: TAGS_HOURS,
        p_limit: TAGS_LIMIT
      })
      if (error) {
        tagsAvailable.value = false
        tags.value = []
        return
      }
      tagsAvailable.value = true
      tags.value = (data ?? [])
        .filter((row) => typeof row.tag === 'string' && row.tag.length >= 2)
        .map((row) => ({ tag: row.tag, postCount: row.post_count, lastUsedAt: row.last_used_at }))
    } catch {
      tagsAvailable.value = false
    }
  }

  /** Load both (cached for a minute unless forced). Client-only. */
  async function load(force = false): Promise<void> {
    if (!import.meta.client) return
    if (!force && loadedAt && Date.now() - loadedAt < CACHE_MS) return
    if (inflight) return inflight
    loading.value = true
    inflight = Promise.all([fetchPosts(), fetchTags()])
      .then(() => {
        loadedAt = Date.now()
      })
      .finally(() => {
        loading.value = false
        inflight = null
      })
    return inflight
  }

  return { posts, tags, postsAvailable, tagsAvailable, loading, load }
}

/** Test seam. */
export function __resetCommunityTrendingForTests(): void {
  posts.value = []
  tags.value = []
  postsAvailable.value = true
  tagsAvailable.value = true
  loading.value = false
  loadedAt = 0
  inflight = null
}
