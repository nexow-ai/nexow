import { isBlockedProfile } from '~/composables/community/useBlockedProfiles'
import type { ProfileFeedMedia } from '~/types/profileFeed'

export type ProfileContentKind = 'photos' | 'videos' | 'widgets'
export interface ProfileContentPost {
  id: string
  profile_id: string
  kind: string
  body: string | null
  visibility: string
  created_at: string
  updated_at: string
  artifact: { title?: string; thumbnail?: string; assetId?: string; locked?: boolean } | null
  media: ProfileFeedMedia[]
}
export interface ProfileContentPage {
  posts: ProfileContentPost[]
  next: { createdAt: string; id: string } | null
}
interface Collection extends ProfileContentPage { loaded: boolean; error: boolean }
type ContentRpc = (name: 'profile_content_page', args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>

/** A bounded page of post metadata, never runnable widget source. Cache belongs
 * to one viewer/profile/tab and survives a permalink's history back. */
export function useProfileContent(profileId: () => string | null, kind: () => ProfileContentKind) {
  const client = useSupabaseClient()
  const auth = useAuth()
  const cache = useState<Record<string, Collection>>('profile-content-pages', () => ({}))
  const key = computed(() => `${auth.userId.value ?? 'anonymous'}:${profileId() ?? ''}:${kind()}`)
  const empty = (): Collection => ({ posts: [], next: null, loaded: false, error: false })
  const page = computed(() => isBlockedProfile(profileId()) ? empty() : cache.value[key.value] ?? empty())
  const loading = ref(false)
  let generation = 0
  let scopeGeneration = 0
  async function visiblePost(id: string): Promise<ProfileContentPost | null> {
    const target = key.value, epoch = scopeGeneration
    const { data, error } = await (client.rpc as unknown as ContentRpc)('profile_content_page', {
      p_profile: profileId(), p_kind: kind(), p_limit: 1, p_ids: [id]
    })
    if (error) throw error
    if (epoch !== scopeGeneration || target !== key.value || isBlockedProfile(profileId())) return null
    return (data as ProfileContentPage)?.posts?.find(post => post.id === id) ?? null
  }
  async function revalidate() {
    const target = key.value, epoch = generation, previous = page.value
    if (!previous.loaded || !previous.posts.length) return
    const allowed = new Set<string>()
    // Recheck only loaded windows, in bounded requests. History-back retains
    // pages/scroll while a revoked post disappears before it can be opened.
    for (let at = 0; at < previous.posts.length; at += 48) {
      const { data, error } = await (client.rpc as unknown as ContentRpc)('profile_content_page', {
        p_profile: profileId(), p_kind: kind(), p_limit: 48, p_ids: previous.posts.slice(at, at + 48).map(post => post.id)
      })
      if (epoch !== generation || target !== key.value) return
      if (error) { cache.value[target] = { ...previous, posts: [], loaded: false, error: true }; return }
      for (const row of (data as ProfileContentPage)?.posts ?? []) allowed.add(row.id)
    }
    const checked = new Set(previous.posts.map(post => post.id))
    if (epoch === generation && target === key.value) cache.value[target] = { ...page.value, posts: page.value.posts.filter(post => !checked.has(post.id) || allowed.has(post.id)) }
  }
  async function load(more = false) {
    const id = profileId()
    if (!id || isBlockedProfile(id) || loading.value) return
    const target = key.value, epoch = ++generation, previous = page.value
    if (more && !previous.next) return
    loading.value = true
    try {
      const { data, error } = await (client.rpc as unknown as ContentRpc)('profile_content_page', {
        p_profile: id, p_kind: kind(), p_limit: 24,
        p_before: more ? previous.next?.createdAt : null, p_before_id: more ? previous.next?.id : null
      })
      if (epoch !== generation || target !== key.value || isBlockedProfile(id)) return
      if (error) throw error
      const result = data as ProfileContentPage
      if (!result || !Array.isArray(result.posts)) throw new Error('Invalid collection')
      const posts = more ? [...previous.posts, ...result.posts.filter(p => !previous.posts.some(old => old.id === p.id))] : result.posts
      cache.value[target] = { posts, next: result.next, loaded: true, error: false }
      // Back navigation keeps a useful window, without retaining every profile.
      for (const old of Object.keys(cache.value).slice(0, -12)) if (old !== target) delete cache.value[old]
    } catch {
      if (epoch === generation && target === key.value) cache.value[target] = { ...previous, error: true }
    } finally { if (epoch === generation) loading.value = false }
  }
  watch(() => auth.userId.value, () => { generation++; scopeGeneration++; loading.value = false; cache.value = {} }, { flush: 'sync' })
  watch(key, () => { generation++; scopeGeneration++; loading.value = false; if (import.meta.client && !page.value.loaded) void load() }, { immediate: true })
  onBeforeUnmount(() => { generation++; scopeGeneration++ })
  return { page, loading, load, revalidate, visiblePost }
}
