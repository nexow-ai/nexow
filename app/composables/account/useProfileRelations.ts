// Followers / following list for any public profile (the lists behind the
// clickable counts in the profile hero). Unlike useCommunityContacts — which is
// scoped to the signed-in viewer's own graph — this is parameterized by the
// viewed profile's id and works signed-out (profile_follows is public-read).
// Keyset-paginated on created_at, newest edge first; each page is hydrated with
// profile rows plus the viewer's own follow state so rows can render a
// follow/unfollow button.

import { ref, type Ref } from 'vue'
import type { Database } from '~/types/database.types'

export type ProfileRelationKind = 'followers' | 'following'

export interface ProfileRelationPerson {
  id: string
  username: string | null
  display_name: string | null
  avatar_url: string | null
  /** Viewer follows this person (drives the row's follow button). */
  followedByViewer: boolean
}

const PAGE_SIZE = 30

export function useProfileRelations(
  profileId: Ref<string | null>,
  kind: Ref<ProfileRelationKind>
) {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()

  const people = ref<ProfileRelationPerson[]>([])
  const loading = ref(false)
  const loadingMore = ref(false)
  const hasMore = ref(false)
  const failed = ref(false)

  /** created_at of the last edge fetched — the keyset cursor for the next page. */
  let cursor: string | null = null
  /** Bumped per load() so a stale in-flight request can't clobber a newer one. */
  let loadSeq = 0

  /** Fetch profile rows for `ids` and the viewer's follow state vs. them. */
  async function hydrate(ids: string[]): Promise<Map<string, ProfileRelationPerson>> {
    const map = new Map<string, ProfileRelationPerson>()
    const unique = [...new Set(ids)]
    if (!unique.length) return map

    const uid = auth.userId.value
    const [{ data: profiles }, iFollow] = await Promise.all([
      supabase.from('profiles').select('id, username, display_name, avatar_url').in('id', unique),
      uid
        ? supabase.from('profile_follows').select('following_id').eq('follower_id', uid).in('following_id', unique)
        : Promise.resolve(null)
    ])

    const followed = new Set((iFollow?.data ?? []).map((r) => r.following_id))
    for (const p of profiles ?? []) {
      map.set(p.id, { ...p, followedByViewer: followed.has(p.id) })
    }
    return map
  }

  /** One page of follow edges around the viewed profile, newest first. */
  async function fetchPage(target: string, before: string | null) {
    let query = supabase
      .from('profile_follows')
      .select('follower_id, following_id, created_at')
      .eq(kind.value === 'followers' ? 'following_id' : 'follower_id', target)
      .order('created_at', { ascending: false })
      .limit(PAGE_SIZE)
    if (before) query = query.lt('created_at', before)

    const { data, error } = await query
    if (error) throw error

    const rows = data ?? []
    const ids = rows.map((r) => (kind.value === 'followers' ? r.follower_id : r.following_id))
    const map = await hydrate(ids)
    return {
      // Order-preserving; drops profiles that vanished between the two queries.
      page: ids.map((id) => map.get(id)).filter((p): p is ProfileRelationPerson => !!p),
      nextCursor: rows.length ? rows[rows.length - 1]!.created_at : null,
      full: rows.length === PAGE_SIZE
    }
  }

  /** Reset and load the first page for the current (profileId, kind). */
  async function load(): Promise<void> {
    const target = profileId.value
    const seq = ++loadSeq
    people.value = []
    cursor = null
    hasMore.value = false
    failed.value = false
    if (!target) return
    loading.value = true
    try {
      const { page, nextCursor, full } = await fetchPage(target, null)
      if (seq !== loadSeq) return
      people.value = page
      cursor = nextCursor
      hasMore.value = full
    } catch {
      if (seq === loadSeq) failed.value = true
    } finally {
      if (seq === loadSeq) loading.value = false
    }
  }

  async function loadMore(): Promise<void> {
    const target = profileId.value
    if (!target || !hasMore.value || loading.value || loadingMore.value || !cursor) return
    const seq = loadSeq
    loadingMore.value = true
    try {
      const { page, nextCursor, full } = await fetchPage(target, cursor)
      if (seq !== loadSeq) return
      // Edges inserted between pages can shift the keyset — dedupe by id.
      const known = new Set(people.value.map((p) => p.id))
      people.value = [...people.value, ...page.filter((p) => !known.has(p.id))]
      cursor = nextCursor
      hasMore.value = full
    } catch {
      if (seq === loadSeq) hasMore.value = false
    } finally {
      if (seq === loadSeq) loadingMore.value = false
    }
  }

  /** Optimistic follow/unfollow for a listed person. */
  async function toggleFollow(person: ProfileRelationPerson): Promise<{ error?: 'notSignedIn' | 'failed' }> {
    const uid = auth.userId.value
    if (!uid) return { error: 'notSignedIn' }
    if (uid === person.id) return {}
    const next = !person.followedByViewer
    person.followedByViewer = next
    const { error } = next
      ? await supabase.from('profile_follows').insert({ follower_id: uid, following_id: person.id })
      : await supabase.from('profile_follows').delete().eq('follower_id', uid).eq('following_id', person.id)
    if (error) {
      person.followedByViewer = !next
      return { error: 'failed' }
    }
    return {}
  }

  return { people, loading, loadingMore, hasMore, failed, load, loadMore, toggleFollow }
}
