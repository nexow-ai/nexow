<script setup lang="ts">
// A tiny split pill previewing a theme's Light and Dark looks side by side: the
// left half is the light page background with the light accent dot, the right
// half the dark background with the dark accent dot. Purely decorative — an
// at-a-glance identifier next to each theme name in the Themes list.
import { accentSwatchBackground, type ThemeDef } from '~/composables/settings/useAppearance'

const props = defineProps<{ light: ThemeDef, dark: ThemeDef }>()

function accentStyle(t: ThemeDef): Record<string, string> {
  return { background: accentSwatchBackground(t.accent) }
}
// The page background as previewed: an explicit surface override wins, then a
// custom neutral tint, else the default per-mode page color.
function bgHex(t: ThemeDef, fallback: string): string {
  return t.surfaces.bg ?? t.neutralCustom ?? fallback
}
const lightBg = computed(() => bgHex(props.light, '#ffffff'))
const darkBg = computed(() => bgHex(props.dark, '#0a0a0a'))
const lightAccent = computed(() => accentStyle(props.light))
const darkAccent = computed(() => accentStyle(props.dark))
</script>

<template>
  <span
    class="inline-flex size-6 shrink-0 overflow-hidden rounded-full border border-default"
    aria-hidden="true"
  >
    <span class="grid flex-1 place-items-center" :style="{ backgroundColor: lightBg }">
      <span class="size-1.5 rounded-full" :style="lightAccent" />
    </span>
    <span class="grid flex-1 place-items-center" :style="{ backgroundColor: darkBg }">
      <span class="size-1.5 rounded-full" :style="darkAccent" />
    </span>
  </span>
</template>
