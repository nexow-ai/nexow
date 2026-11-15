<script setup lang="ts">
// A responsive grid of theme cards (ThemeCard). Two columns at the Settings
// panel's default 320px, more as the panel widens. Parents own apply / dirty /
// share / lock logic and pass menu items + badges per tile; an `#after` slot
// takes one extra tile (the "New theme" card).
import { useAppearance } from '~/composables/settings/useAppearance'
import type { ThemeGridItem } from '~/themes/themeCard'

export type { ThemeGridItem } from '~/themes/themeCard'

const props = defineProps<{
  items: ThemeGridItem[]
  /** Which half every card shows. Defaults to the app's active mode. */
  mode?: 'light' | 'dark'
}>()

const emit = defineEmits<{
  select: [id: string]
}>()

const { activeKey } = useAppearance()
const shownMode = computed(() => props.mode ?? activeKey.value)
</script>

<template>
  <div class="grid grid-cols-[repeat(auto-fill,minmax(6.75rem,1fr))] gap-2">
    <ThemesThemeCard
      v-for="item in items"
      :key="item.id"
      :item="item"
      :mode="shownMode"
      @select="emit('select', $event)"
    />
    <slot name="after" />
  </div>
</template>
