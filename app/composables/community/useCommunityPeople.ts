// People discovery: search public profiles by handle / display name and follow
// them. Uses the search_profiles RPC (one DB round trip, trigram-indexed ILIKE)
// with self → friends → followers → following → public ranking done server-side.
// While the RPC is in flight, already-loaded graph lists are searched locally
// for instant feedback.

import type { Database } from '~/types/database.types'
import type { RelationPerson } from '~/composables/community/useCommunityFriends'

export type ProfileRelation = 'self' | 'friend' | 'follower' | 'following' | null

export interface CommunityPerson {
  id: string
  username: string | null
  display_name: string | null
  avatar_url: string | null
  following: boolean
  relation: ProfileRelation
}

const MIN_CHARS = 2
const RPC_LIMIT = 20
const SUGGEST_LIMIT = 8

const RELATION_RANK: Record<NonNullable<ProfileRelation>, number> = {
  self: 0,
  friend: 1,
  follower: 2,
  following: 3
}

function sanitizeQuery(raw: string): string {
  return raw.trim().replace(/[,()%_*\\]/g, ' ').trim()
}

function relationRank(relation: ProfileRelation): number {
  return relation ? RELATION_RANK[relation] : 4
}

function matchRank(
  row: Pick<CommunityPerson, 'username' | 'display_name'>,
  clean: string
): number {
  const q = clean.toLowerCase()
  const username = (row.username ?? '').toLowerCase()
  const displayName = (row.display_name ?? '').toLowerCase()
  if (username === q || displayName === q) return 0
  if (username.startsWith(q) || displayName.startsWith(q)) return 1
  return 2
}

function displayLabel(row: Pick<CommunityPerson, 'username' | 'display_name'>): string {
  return row.display_name || row.username || ''
}

function matchesQuery(
  row: Pick<CommunityPerson, 'username' | 'display_name'>,
  clean: string
): boolean {
  const q = clean.toLowerCase()
  const username = (row.username ?? '').toLowerCase()
  const displayName = (row.display_name ?? '').toLowerCase()
  return username.includes(q) || displayName.includes(q)
}

function sortPeople(rows: CommunityPerson[], clean: string): CommunityPerson[] {
  return [...rows].sort((a, b) => {
    const byRelation = relationRank(a.relation) - relationRank(b.relation)
    if (byRelation !== 0) return byRelation
    const byMatch = matchRank(a, clean) - matchRank(b, clean)
    if (byMatch !== 0) return byMatch
    return displayLabel(a).localeCompare(displayLabel(b), undefined, { sensitivity: 'base' })
  })
}

function toCommunityPerson(
  row: RelationPerson,
  relation: ProfileRelation
): CommunityPerson {
  return {
    id: row.id,
    username: row.username,
    display_name: row.display_name,
    avatar_url: row.avatar_url,
    following: row.followedByViewer,
    relation
  }
}

function localGraphMatches(clean: string): CommunityPerson[] {
  const { friends, followers, following } = useCommunityFriends()
  const seen = new Set<string>()
  const out: CommunityPerson[] = []

  const tiers: Array<{ list: RelationPerson[]; relation: ProfileRelation }> = [
    { list: friends.value, relation: 'friend' },
    { list: followers.value, relation: 'follower' },
    { list: following.value, relation: 'following' }
  ]

  for (const { list, relation } of tiers) {
    for (const person of list) {
      if (seen.has(person.id) || !matchesQuery(person, clean)) continue
      seen.add(person.id)
      out.push(toCommunityPerson(person, relation))
    }
  }

  return sortPeople(out, clean)
}

function mergeResults(local: CommunityPerson[], remote: CommunityPerson[], clean: string): CommunityPerson[] {
  const byId = new Map<string, CommunityPerson>()
  for (const person of remote) byId.set(person.id, person)
  for (const person of local) {
    if (!byId.has(person.id)) byId.set(person.id, person)
  }
  return sortPeople([...byId.values()], clean).slice(0, RPC_LIMIT)
}

function mapRpcRow(
  row: Database['public']['Functions']['search_profiles']['Returns'][number]
): CommunityPerson {
  const relation = row.relation as ProfileRelation
  return {
    id: row.id,
    username: row.username,
    display_name: row.display_name,
    avatar_url: row.avatar_url,
    following: row.following,
    relation: relation === 'self' || relation === 'friend' || relation === 'follower' || relation === 'following'
      ? relation
      : null
  }
}

export function useCommunityPeople() {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()
  const { loadAll, friends, followers, following } = useCommunityFriends()

  const query = ref('')
  const results = ref<CommunityPerson[]>([])
  const suggestions = ref<CommunityPerson[]>([])
  const loading = ref(false)
  const suggestionsLoading = ref(false)
  const searched = ref(false)

  let searchSeq = 0
  let suggestSeq = 0
  let graphPrefetchStarted = false
  let suggestionsLoaded = false

  function prefetchGraph(): void {
    if (!import.meta.client || graphPrefetchStarted || !auth.userId.value) return
    graphPrefetchStarted = true
    if (friends.value.length || followers.value.length || following.value.length) return
    void loadAll()
  }

  function selfProfileMatches(clean: string): CommunityPerson[] {
    const uid = auth.userId.value
    const profile = auth.profile.value
    if (!uid || !profile || !matchesQuery(profile, clean)) return []
    return [{
      id: uid,
      username: profile.username,
      display_name: profile.display_name,
      avatar_url: profile.avatar_url,
      following: false,
      relation: 'self'
    }]
  }

  async function search(): Promise<void> {
    const clean = sanitizeQuery(query.value)
    if (clean.length < MIN_CHARS) {
      results.value = []
      searched.value = false
      return
    }

    const seq = ++searchSeq
    searched.value = true
    loading.value = true
    prefetchGraph()
    if (auth.userId.value && !auth.profile.value) await auth.loadProfile()

    const local = auth.userId.value ? [...selfProfileMatches(clean), ...localGraphMatches(clean)] : []
    if (local.length && seq === searchSeq) results.value = local

    try {
      const { data, error } = await supabase.rpc('search_profiles', {
        p_query: clean,
        p_limit: RPC_LIMIT
      })
      if (seq !== searchSeq) return
      if (error) {
        if (!local.length) results.value = []
        return
      }
      const remote = (data ?? []).map(mapRpcRow)
      results.value = mergeResults(local, remote, clean)
    } finally {
      if (seq === searchSeq) loading.value = false
    }
  }

  /** Prefetch "who to follow" rows for the search empty state. Idempotent. */
  async function loadSuggestions(force = false): Promise<void> {
    if (suggestionsLoaded && !force) return
    const seq = ++suggestSeq
    suggestionsLoading.value = true
    try {
      const { data, error } = await supabase.rpc('suggested_profiles', {
        p_limit: SUGGEST_LIMIT
      })
      if (seq !== suggestSeq) return
      if (error) {
        suggestions.value = []
        return
      }
      suggestions.value = (data ?? []).map(mapRpcRow)
      suggestionsLoaded = true
    } finally {
      if (seq === suggestSeq) suggestionsLoading.value = false
    }
  }

  async function toggleFollow(person: CommunityPerson): Promise<{ error?: string }> {
    const uid = auth.userId.value
    if (!uid) return { error: 'notSignedIn' }
    if (person.relation === 'self' || person.id === uid) return {}
    const next = !person.following
    person.following = next
    // Keep the empty-state list in sync when following from recommendations.
    if (next) suggestions.value = suggestions.value.filter((row) => row.id !== person.id)
    const { error } = next
      ? await supabase.from('profile_follows').insert({ follower_id: uid, following_id: person.id })
      : await supabase.from('profile_follows').delete().eq('follower_id', uid).eq('following_id', person.id)
    if (error) {
      person.following = !next
      return { error: 'failed' }
    }
    return {}
  }

  return {
    query,
    results,
    suggestions,
    loading,
    suggestionsLoading,
    searched,
    search,
    loadSuggestions,
    toggleFollow
  }
}
