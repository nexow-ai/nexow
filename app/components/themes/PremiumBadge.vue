<script setup lang="ts">
// The lock marker on a Supporter/Sponsor appearance control.
//
// Two shapes, and the difference is structural, not cosmetic:
//   chip   — stands alone next to a section title, and IS the route to the plans,
//            so a lock is never a dead end.
//   corner — overlays a swatch tile that is already a <button>. It renders as a
//            plain <span> with a title (a nested <button> is invalid HTML, and a
//            tooltip trigger inside a button fights the outer control for hover);
//            the tile's own handler sends locked picks to the same place.
//
// Both carry the TIER's hue and mark, so a Sponsor-only tile never looks like a
// Supporter one — the lock says which plan, not just "paid".
import { TIER_LOOKS } from '~/themes/tiers'
import type { AppearanceTier } from '~/billing/entitlements'

const { promptUpgrade } = usePremiumUi()
const { t } = useI18n({ useScope: 'global' })

const props = withDefaults(defineProps<{
  variant?: 'chip' | 'corner'
  tier?: AppearanceTier
}>(), { variant: 'chip', tier: 'supporter' })

const look = computed(() => TIER_LOOKS[props.tier])
const tierName = computed(() => t(`themes.editor.tier.${props.tier}`))
const tooltip = computed(() => t('themes.editor.tier.lockedHint', { tier: tierName.value }))
</script>

<template>
  <span
    v-if="variant === 'corner'"
    class="premium-corner absolute right-1 top-1 grid size-4 place-items-center rounded-full"
    :style="{ '--tier': look.accent }"
    :title="tooltip"
  >
    <UIcon name="i-lucide-lock" class="size-2.5" />
  </span>

  <UTooltip v-else :text="tooltip">
    <button
      type="button"
      class="premium-chip inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium transition"
      :style="{ '--tier': look.accent }"
      @click.stop="promptUpgrade()"
    >
      <ThemesTierMark :tier="tier" :size="10" />
      <span>{{ tierName }}</span>
    </button>
  </UTooltip>
</template>

<style scoped>
.premium-corner {
  color: var(--tier);
  background: color-mix(in oklch, var(--ui-bg) 85%, transparent);
  box-shadow: 0 1px 3px rgb(0 0 0 / 0.18);
  border: 1px solid color-mix(in oklch, var(--tier) 45%, transparent);
}
.premium-chip {
  color: color-mix(in oklch, var(--tier) 70%, var(--ui-text-highlighted));
  background: color-mix(in oklch, var(--tier) 14%, transparent);
}
.premium-chip:hover {
  background: color-mix(in oklch, var(--tier) 26%, transparent);
}
</style>
