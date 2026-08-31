<script setup lang="ts">
// A pick-me tile for one boot-splash loader, running a miniature of the real
// animation (ThemesLoaderMark) so the choice is made by watching it rather than by
// reading a word.
import type { SplashLoaderKey } from '~/composables/settings/useAppearance'
import type { AppearanceTier } from '~/billing/entitlements'

defineProps<{
  loader: SplashLoaderKey
  label: string
  selected: boolean
  locked: boolean
  /** Progress fill color — the theme's resolved splash fill. */
  fill: string
  /** Which plan this loader belongs to — drives the lock's colour and mark. */
  tier: AppearanceTier
}>()

defineEmits<{ select: [] }>()
</script>

<template>
  <button
    type="button"
    class="group relative flex flex-col items-center gap-1 focus:outline-none"
    :aria-pressed="selected"
    :aria-label="label"
    @click="$emit('select')"
  >
    <span
      class="relative grid h-11 w-full place-items-center overflow-hidden rounded-md border bg-elevated transition"
      :class="[
        selected ? 'border-primary ring-1 ring-primary' : 'border-default group-hover:border-accented',
        locked ? 'opacity-60' : ''
      ]"
    >
      <ThemesLoaderMark :loader="loader" :fill="fill" />

      <ThemesPremiumBadge v-if="locked" variant="corner" :tier="tier" />
    </span>
    <span
      class="text-[10px] leading-none transition"
      :class="selected ? 'text-primary' : 'text-dimmed group-hover:text-muted'"
    >{{ label }}</span>
  </button>
</template>
