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
const { promptUpgrade } = usePremiumUi()
const { t } = useI18n()

withDefaults(defineProps<{ variant?: 'chip' | 'corner' }>(), { variant: 'chip' })
</script>

<template>
  <span
    v-if="variant === 'corner'"
    class="absolute right-1 top-1 grid size-4 place-items-center rounded-full bg-default/85 text-primary shadow-sm ring-1 ring-default"
    :title="t('themes.editor.premium.tooltip')"
  >
    <UIcon name="i-lucide-lock" class="size-2.5" />
  </span>

  <UTooltip v-else :text="t('themes.editor.premium.tooltip')">
    <button
      type="button"
      class="inline-flex items-center gap-1 rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary transition hover:bg-primary/20"
      @click.stop="promptUpgrade()"
    >
      <UIcon name="i-lucide-sparkles" class="size-2.5" />
      <span>{{ t('themes.editor.premium.badge') }}</span>
    </button>
  </UTooltip>
</template>
