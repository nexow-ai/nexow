<script setup lang="ts">
// The lock chip on a Supporter/Sponsor appearance control. Rendered as a button
// so the lock is a route to the plans rather than a dead end — every locked
// option in the theme editor routes through here.
const { promptUpgrade } = usePremiumUi()
const { t } = useI18n()

withDefaults(defineProps<{
  /** `chip` sits inline next to a section title; `corner` overlays a swatch tile. */
  variant?: 'chip' | 'corner'
}>(), { variant: 'chip' })
</script>

<template>
  <UTooltip :text="t('themes.editor.premium.tooltip')">
    <button
      v-if="variant === 'chip'"
      type="button"
      class="inline-flex items-center gap-1 rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary transition hover:bg-primary/20"
      @click.stop="promptUpgrade()"
    >
      <UIcon name="i-lucide-sparkles" class="size-2.5" />
      <span>{{ t('themes.editor.premium.badge') }}</span>
    </button>
    <button
      v-else
      type="button"
      class="absolute right-1 top-1 grid size-4 place-items-center rounded-full bg-default/85 text-primary shadow-sm ring-1 ring-default transition hover:bg-default"
      :aria-label="t('themes.editor.premium.tooltip')"
      @click.stop="promptUpgrade()"
    >
      <UIcon name="i-lucide-lock" class="size-2.5" />
    </button>
  </UTooltip>
</template>
