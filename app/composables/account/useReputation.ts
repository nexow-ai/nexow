// Gathers the reputation stat snapshot for the signed-in user and computes the
// score/badges (see ~/utils/reputation.ts for the pure math). Everything read
// here is the user's own data behind RLS the client can already query.

import type { Database } from '~/types/database.types'
import {
  advanceSeenTiers,
  computeReputation,
  diffTierUnlocks,
  type ReputationStats,
  type SeenTiers
} from '~/utils/reputation'
import { loadReputationStats } from '~/utils/reputationLoad'
import { unlockToModalItem } from '~/composables/account/useBadgeModal'
import { useBadgeRewards } from '~/composables/account/useBadgeRewards'

/** tier (1..3) → the level id whose display name doubles as the tier name. */
const TIER_LEVEL_IDS = ['', 'bronze', 'silver', 'gold'] as const

// Session-level dedupe: the You-tab strip and the Account wall both load the
// snapshot; a freshly crossed tier must announce exactly once.
const announcedUnlocks = new Set<string>()

export function useReputation() {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()
  const user = useSupabaseUser()
  const { t } = useI18n({ useScope: 'global' })
  const history = useNoticeHistory()
  const { enqueueUnlocks } = useBadgeModal()
  const rewards = useBadgeRewards()

  // Per-account last-seen tiers (device-local): crossing a threshold since the
  // previous look opens a celebration modal; the first look on a device only
  // baselines silently (see diffTierUnlocks).
  const seenTiers = usePersistedJsonState<Record<string, SeenTiers>>('nexow-reputation-seen', () => ({}))

  function announceUnlocks(uid: string) {
    const current = summary.value
    if (!current) return
    const prev = seenTiers.value[uid] ?? null
    const fresh = []
    for (const unlock of diffTierUnlocks(prev, current)) {
      const key = `${uid}:${unlock.id}:${unlock.tier}`
      if (announcedUnlocks.has(key)) continue
      announcedUnlocks.add(key)
      fresh.push(unlockToModalItem(unlock))
      // Notices history still records the unlock (no toast — the modal is the UX).
      // These are the rows the achievements chart is built from, so they carry the
      // badge id and tier: the log has to survive as DATA, not just as a sentence.
      const tierLabel = unlock.legendary
        ? t('account.reputation.level.legend')
        : unlock.rare
          ? t('account.reputation.rare')
          : t(`account.reputation.level.${TIER_LEVEL_IDS[unlock.tier]}`)
      history.record({
        level: 'success',
        kind: 'achievement',
        source: 'reputation',
        title: t('account.reputation.unlockedTitle'),
        description: t('account.reputation.unlockedBody', {
          tier: tierLabel,
          title: t(`account.reputation.achievements.${unlock.id}.title`)
        }),
        meta: {
          badge: unlock.id,
          tier: unlock.tier,
          credits: unlock.credits,
          ...(unlock.legendary ? { legendary: true } : {}),
          ...(unlock.rare ? { rare: true } : {})
        }
      })
    }
    if (fresh.length) enqueueUnlocks(fresh)
    // Advance, never replace: a snapshot whose stats read lower (transient
    // zero, deleted content) must not erase already-announced tiers, or the
    // next accurate snapshot would announce them again.
    seenTiers.value = { ...seenTiers.value, [uid]: advanceSeenTiers(prev, current) }
  }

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
      announceUnlocks(uid)
      // Then the money: read what the ledger has paid for these badges and ask
      // the server to pay the rest. Fire-and-forget — the wall never waits on it.
      if (summary.value) void rewards.settle(uid, summary.value)
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e)
    } finally {
      loading.value = false
    }
  }

  return {
    stats,
    summary,
    loading,
    error,
    load,
    /** What the ledger has paid per (badge, tier) — see useBadgeRewards. */
    rewards: rewards.paid,
    rewardsTotal: rewards.paidTotal,
    claimingRewards: rewards.claiming
  }
}
