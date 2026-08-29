// The credits a user's badges have paid — and the poke that gets the rest paid.
//
// Badges are computed on the client (useReputation) from data the user can read;
// the MONEY is not. This composable keeps the ledger's view of what has been
// paid (badge_rewards, RLS-scoped to the owner), compares it with what the
// summary says is earned, and when something is owed asks the server to pay it
// (POST /api/reputation/claim-rewards). The server recomputes everything with
// the service role and pays what IT finds — the request carries nothing, it is
// only a "please look".
//
// Module-level state, like useCredits: the Account wall, the You-tab strip and
// the boot-time load in the Dock all read one ledger and share one in-flight
// claim, so two surfaces loading at once make one request, not two.

import type { Database } from '~/types/database.types'
import type { ClaimRewardsResponse } from '~~/server/api/reputation/claim-rewards.post'
import { badgeRewardKey, earnedBadgeRewards, type ReputationSummary } from '~/utils/reputation'
import { notify } from '~/utils/notify'

export interface PaidBadgeReward {
  id: string
  tier: number
  credits: number
  /** Epoch ms when the ledger paid it. */
  at: number
}

/** badgeRewardKey(id, tier) → what was paid for it. */
export type BadgeRewardLedger = ReadonlyMap<string, PaidBadgeReward>

/**
 * A (badge, tier) the server looked at and did not pay is not verified from
 * where it sits (a widget that has not replicated yet, a count it could not
 * read). Asking again on every load would hammer a route that runs sixteen
 * queries, so a declined key rests this long before the next look retries it.
 */
const DECLINED_TTL_MS = 15 * 60_000

const _paid = ref<Map<string, PaidBadgeReward>>(new Map())
const _uid = ref<string | null>(null)
const _claiming = ref(false)
let _inflight: Promise<void> | null = null
/** `${uid}:${key}` → when the server last declined it. */
const _declined = new Map<string, number>()

export function useBadgeRewards() {
  const supabase = useSupabaseClient<Database>()
  const credits = useCredits()
  const { t } = useI18n({ useScope: 'global' })

  const paid = computed<BadgeRewardLedger>(() => _paid.value)
  const paidTotal = computed(() => {
    let total = 0
    for (const reward of _paid.value.values()) total += reward.credits
    return total
  })
  const claiming = computed(() => _claiming.value)

  /** Replace the ledger with the server's rows. False when the read was refused
   *  (then nothing is owed as far as this look can tell — never claim blind). */
  async function loadPaid(uid: string): Promise<boolean> {
    let data: Array<{ badge_id: string; tier: number; credits: number; granted_at: string }> | null = null
    try {
      const res = await supabase
        .from('badge_rewards')
        .select('badge_id, tier, credits, granted_at')
        .eq('user_id', uid)
      if (res.error) return false
      data = res.data
    } catch {
      // A thrown query (offline, aborted) is as unreadable as a refused one.
      return false
    }
    const next = new Map<string, PaidBadgeReward>()
    for (const row of data ?? []) {
      const at = Date.parse(row.granted_at)
      next.set(badgeRewardKey(row.badge_id, row.tier), {
        id: row.badge_id,
        tier: row.tier,
        credits: Number(row.credits),
        at: Number.isNaN(at) ? Date.now() : at
      })
    }
    _uid.value = uid
    _paid.value = next
    return true
  }

  function isResting(uid: string, key: string, now: number): boolean {
    const since = _declined.get(`${uid}:${key}`)
    if (since == null) return false
    if (now - since < DECLINED_TTL_MS) return true
    _declined.delete(`${uid}:${key}`)
    return false
  }

  /**
   * Read what has been paid, then ask the server to pay whatever the summary
   * says is earned and the ledger says is not. Safe to call after every load:
   * it only goes to the network when something looks owed.
   */
  async function settle(uid: string, summary: ReputationSummary): Promise<void> {
    if (!import.meta.client) return
    if (_inflight) return _inflight
    _inflight = (async () => {
      if (!(await loadPaid(uid))) return
      const now = Date.now()
      const owed = earnedBadgeRewards(summary).filter((reward) => {
        const key = badgeRewardKey(reward.id, reward.tier)
        return !_paid.value.has(key) && !isResting(uid, key, now)
      })
      if (!owed.length) return

      _claiming.value = true
      try {
        const res = await $fetch<ClaimRewardsResponse>('/api/reputation/claim-rewards', {
          method: 'POST',
          body: {}
        })
        const grantedAt = Date.now()
        const next = new Map(_paid.value)
        for (const reward of res.granted ?? []) {
          next.set(badgeRewardKey(reward.id, reward.tier), {
            id: reward.id,
            tier: reward.tier,
            credits: Number(reward.credits),
            at: grantedAt
          })
        }
        // What the server did not pay, it did not verify: rest it, don't nag.
        for (const reward of owed) {
          const key = badgeRewardKey(reward.id, reward.tier)
          if (!next.has(key)) _declined.set(`${uid}:${key}`, grantedAt)
        }
        // Keyed by uid: an account switch mid-request must not paint the new
        // account's wall with the old account's payments.
        if (_uid.value !== uid) return
        _paid.value = next

        const count = res.granted?.length ?? 0
        if (count > 0) {
          credits.refresh()
          notify({
            level: 'success',
            kind: 'system',
            source: 'credits',
            title: t('account.reputation.reward.toastTitle'),
            description: t(
              'account.reputation.reward.toastBody',
              { n: Number(res.total ?? 0).toLocaleString(), count },
              count
            ),
            meta: { credits: Number(res.total ?? 0), badges: count },
            force: true
          })
        }
      } catch {
        // Signed out, billing off, offline — nothing was paid; the next load asks again.
      } finally {
        _claiming.value = false
      }
    })().finally(() => {
      _inflight = null
    })
    return _inflight
  }

  /** Drop everything on sign-out so one account's payments never show for the next. */
  function reset(): void {
    _paid.value = new Map()
    _uid.value = null
    _declined.clear()
  }

  return { paid, paidTotal, claiming, settle, reset }
}

/** Test hook: the module-level ledger + rest list, back to empty. */
export function __resetBadgeRewardsForTests(): void {
  _paid.value = new Map()
  _uid.value = null
  _claiming.value = false
  _inflight = null
  _declined.clear()
}
