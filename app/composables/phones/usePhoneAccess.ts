// What this account may do with phones — the client half of the gate whose
// authority lives in server/utils/phones/access.ts. Decides what to OFFER (the
// hero tile, the power button); the routes decide what gets SERVED. Modelled on
// useWebEmbedAccess, including the instance-safe translator.

import { computed, getCurrentInstance } from 'vue'
import { useI18n } from '#imports'
import { phoneCaps, phoneEntitled, phoneTier, type PhoneFeature } from '~/billing/phoneTiers'
import { usePhones } from './usePhones'

export function usePhoneAccess() {
  const t = getCurrentInstance()
    ? useI18n({ useScope: 'global' }).t
    : (useNuxtApp().$i18n as { t: (key: string, named?: Record<string, unknown>) => string }).t
  const { tier, promptUpgrade } = usePremiumUi()
  const { list } = usePhones()

  function allows(feature: PhoneFeature): boolean {
    return phoneEntitled(tier.value, feature)
  }

  /** The plan that unlocks `feature`, named the way the plans page names it. */
  function planName(feature: PhoneFeature = 'create'): string {
    return t(`themes.editor.tier.${phoneTier(feature)}`)
  }

  function lockedHint(feature: PhoneFeature = 'create'): string {
    return t('themes.editor.tier.lockedHint', { tier: planName(feature) })
  }

  const tierAllows = computed(() => allows('create'))
  const cap = computed(() => phoneCaps(tier.value).maxPhones)
  const used = computed(() => list.value.filter((p) => p.status !== 'deleting').length)
  const atCap = computed(() => used.value >= cap.value)

  return {
    tier,
    /** The plan allows phones at all. */
    tierAllows,
    cap,
    used,
    atCap,
    /** The plan allows phones AND there is room for one more. */
    canCreate: computed(() => tierAllows.value && !atCap.value),
    allows,
    planName,
    lockedHint,
    promptUpgrade
  }
}
