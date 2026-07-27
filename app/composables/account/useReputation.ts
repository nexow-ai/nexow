// Gathers the reputation stat snapshot for the signed-in user and computes the
// score/badges (see ~/utils/reputation.ts for the pure math). Everything read
// here is the user's own data behind RLS the client can already query.

import type { Database } from '~/types/database.types'
import { computeReputation, type ReputationStats } from '~/utils/reputation'
import { loadReputationStats } from '~/utils/reputationLoad'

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
      stats.value = await loadReputationStats(
        supabase,
        uid,
        (user.value as { created_at?: string } | null)?.created_at
      )
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e)
    } finally {
      loading.value = false
    }
  }

  return { stats, summary, loading, error, load }
}
