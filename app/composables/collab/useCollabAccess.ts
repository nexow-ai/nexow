// What this account may do with live screen collaboration — the client half of
// the gate whose authority lives in server/utils/collabAccess.ts.
//
// One composable rather than a `has('supporter')` scattered through the invite
// modal, the tab menu and the canvas menu, because "which plan buys what" is a
// product decision that has to change in one place, and because the copy has to
// agree with it: a button that says Supporter while the route enforces Sponsor is
// worse than either rule on its own.
//
// This decides what to OFFER. The routes decide what to ALLOW — hosting spends a
// Realtime connection per participant for the life of a session, so nothing here
// is load-bearing for cost. What it IS load-bearing for is honesty: never show
// someone a button that will 402, and never make a lock a dead end.
//
// Note what is deliberately absent: any notion of a guest's entitlement. Joining
// is free, so there is nothing here to ask about it.

import { computed, getCurrentInstance } from 'vue'
import { useI18n } from '#imports'
import {
  COLLAB_SEATS,
  collabEntitled,
  collabSeats,
  collabSessionLimit,
  collabTier,
  type CollabFeature
} from '~/billing/collabTiers'

export function useCollabAccess() {
  // Instance-safe translator, the useWebEmbedAccess pattern: this is reached
  // through useScreenCollab, which a test harness may build outside a component
  // — and there vue-i18n's useI18n() throws "Must be called at the top of a
  // `setup` function". The app has no component-local messages, so the global
  // scope is identical either way.
  const t = getCurrentInstance()
    ? useI18n({ useScope: 'global' }).t
    : (useNuxtApp().$i18n as { t: (key: string, named?: Record<string, unknown>) => string }).t
  const { tier, promptUpgrade } = usePremiumUi()

  function allows(feature: CollabFeature): boolean {
    return collabEntitled(tier.value, feature)
  }

  /** The plan that unlocks `feature`, named the way the plans page names it. */
  function planName(feature: CollabFeature): string {
    return t(`themes.editor.tier.${collabTier(feature)}`)
  }

  const seatLimit = computed(() => collabSeats(tier.value))

  return {
    /** Turn a screen into a live session at all. */
    canHost: computed(() => allows('host')),
    /** Run more than one of your own screens live at the same time. */
    canMultiSession: computed(() => allows('multiSession')),
    /** Presenter mode — pull everyone's viewport to yours. */
    canPresent: computed(() => allows('presenter')),
    /** Collaborators besides the owner this plan may have in one session. */
    seatLimit,
    /** How many live sessions this plan may run at once. */
    sessionLimit: computed(() => collabSessionLimit(tier.value)),
    /** Seats left given how many are taken. Never negative — a plan downgrade
     *  can leave someone over their limit, and a negative number in that copy
     *  would read as a bug rather than as "you're full". */
    seatsLeft: (used: number) => Math.max(0, seatLimit.value - used),
    /** Both tiers' seat counts, for the gate card that compares them. */
    seats: COLLAB_SEATS,
    allows,
    planName,
    /** One sentence for a locked surface: what it costs, in the user's language. */
    lockedHint: (feature: CollabFeature) =>
      t('themes.editor.tier.lockedHint', { tier: planName(feature) }),
    /** The refusal a caller shows when it has to explain itself alone. */
    lockedMessage: (feature: CollabFeature) =>
      t('collab.errors.tierRequired', { tier: planName(feature) }),
    /** Open the plans page. Paired with every refusal, never used alone. */
    promptUpgrade
  }
}
