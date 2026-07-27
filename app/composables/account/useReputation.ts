// Gathers the reputation stat snapshot for the signed-in user and computes the
// score/badges (see ~/utils/reputation.ts for the pure math). Everything read
// here is the user's own data behind RLS the client can already query; likes /
// comments / installs received are summed off the user's own post rows rather
// than counting foreign tables.

import type { Database } from '~/types/database.types'
import { computeReputation, type ReputationStats } from '~/utils/reputation'
import { getLibrary, isDraftEntry } from '~/widgets/db'

const MS_PER_DAY = 86_400_000

export function useReputation() {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()
  const user = useSupabaseUser()

  const stats = ref<ReputationStats | null>(null)
  const loading = ref(false)
  const error = ref<string | null>(null)

  const summary = computed(() => stats.value ? computeReputation(stats.value) : null)

  async function load() {
    const uid = auth.userId.value
    if (!uid) {
      stats.value = null
      return
    }
    loading.value = true
    error.value = null
    try {
      const [posts, commentsWritten, followers, contacts, assets, boards, bots, library] = await Promise.all([
        supabase.from('profile_posts').select('like_count, comment_count').eq('profile_id', uid).limit(1000),
        supabase.from('profile_post_comments').select('id', { count: 'exact', head: true }).eq('profile_id', uid),
        supabase.from('profile_follows').select('follower_id', { count: 'exact', head: true }).eq('following_id', uid),
        supabase.from('profile_contacts').select('profile_a', { count: 'exact', head: true }).or(`profile_a.eq.${uid},profile_b.eq.${uid}`),
        supabase.from('marketplace_assets').select('install_count').eq('author_id', uid).limit(1000),
        supabase.from('profile_boards').select('id', { count: 'exact', head: true }).eq('profile_id', uid),
        supabase.from('bots').select('id', { count: 'exact', head: true }).eq('user_id', uid),
        getLibrary()
      ])

      const postRows = posts.data ?? []
      const assetRows = assets.data ?? []
      const createdAt = user.value?.created_at ? Date.parse(user.value.created_at) : Number.NaN

      stats.value = {
        posts: postRows.length,
        likesReceived: postRows.reduce((sum, row) => sum + (row.like_count ?? 0), 0),
        commentsReceived: postRows.reduce((sum, row) => sum + (row.comment_count ?? 0), 0),
        commentsWritten: commentsWritten.count ?? 0,
        followers: followers.count ?? 0,
        contacts: contacts.count ?? 0,
        widgetsBuilt: library.filter((entry) => !isDraftEntry(entry)).length,
        assetsPublished: assetRows.length,
        installsReceived: assetRows.reduce((sum, row) => sum + (row.install_count ?? 0), 0),
        boards: boards.count ?? 0,
        bots: bots.count ?? 0,
        accountAgeDays: Number.isNaN(createdAt)
          ? 0
          : Math.max(0, Math.floor((Date.now() - createdAt) / MS_PER_DAY))
      }
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e)
    } finally {
      loading.value = false
    }
  }

  return { stats, summary, loading, error, load }
}
