// People discovery: search public profiles by handle / display name and follow
// them. Reading profiles is public; following is auth-gated by the caller. Follow
// state is resolved per result so the button reflects the viewer's graph.

import type { Database } from '~/types/database.types'

export interface CommunityPerson {
  id: string
  username: string | null
  display_name: string | null
  avatar_url: string | null
  following: boolean
}

const MIN_CHARS = 2

export function useCommunityPeople() {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()

  const query = ref('')
  const results = ref<CommunityPerson[]>([])
  const loading = ref(false)
  const searched = ref(false)

  async function search(): Promise<void> {
    // Strip characters that would break the PostgREST or() filter DSL or act as
    // ilike wildcards, so raw input can't inject either.
    const clean = query.value.trim().replace(/[,()%_*\\]/g, ' ').trim()
    if (clean.length < MIN_CHARS) {
      // Short/empty query: fall back to the hint state, don't show "no results".
      results.value = []
      searched.value = false
      return
    }
    searched.value = true
    loading.value = true
    try {
      const like = `%${clean}%`
      const { data, error } = await supabase
        .from('profiles')
        .select('id, username, display_name, avatar_url')
        .not('username', 'is', null)
        .or(`username.ilike.${like},display_name.ilike.${like}`)
        .limit(20)
      if (error) {
        results.value = []
        return
      }
      const uid = auth.userId.value
      const rows = (data ?? []).filter((row) => row.id !== uid)

      const followingSet = new Set<string>()
      if (uid && rows.length) {
        const { data: follows } = await supabase
          .from('profile_follows')
          .select('following_id')
          .eq('follower_id', uid)
          .in('following_id', rows.map((row) => row.id))
        for (const row of follows ?? []) followingSet.add(row.following_id)
      }

      results.value = rows.map((row) => ({ ...row, following: followingSet.has(row.id) }))
    } finally {
      loading.value = false
    }
  }

  async function toggleFollow(person: CommunityPerson): Promise<{ error?: string }> {
    const uid = auth.userId.value
    if (!uid) return { error: 'notSignedIn' }
    const next = !person.following
    person.following = next
    const { error } = next
      ? await supabase.from('profile_follows').insert({ follower_id: uid, following_id: person.id })
      : await supabase.from('profile_follows').delete().eq('follower_id', uid).eq('following_id', person.id)
    if (error) {
      person.following = !next
      return { error: 'failed' }
    }
    return {}
  }

  return { query, results, loading, searched, search, toggleFollow }
}
