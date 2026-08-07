<script setup lang="ts">
// A tiny split pill previewing a theme's Light and Dark looks side by side: the
// left half is the light page background with the light accent dot, the right
// half the dark background with the dark accent dot. Purely decorative — an
// at-a-glance identifier in theme grids and pickers.
import { accentSwatchBackground, type ThemeDef } from '~/composables/settings/useAppearance'

const props = withDefaults(defineProps<{
  light: ThemeDef
  dark: ThemeDef
  /** Circle size. `md` matches the classic list swatch. */
  size?: 'sm' | 'md' | 'lg'
}>(), { size: 'md' })

const shellClass = computed(() => ({
  sm: 'size-5',
  md: 'size-6',
  lg: 'size-7'
}[props.size]))

const dotClass = computed(() => ({
  sm: 'size-1',
  md: 'size-1.5',
  lg: 'size-1.5'
}[props.size]))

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
    class="inline-flex shrink-0 overflow-hidden rounded-full border border-default"
    :class="shellClass"
    aria-hidden="true"
  >
    <span class="grid flex-1 place-items-center" :style="{ backgroundColor: lightBg }">
      <span class="rounded-full" :class="dotClass" :style="lightAccent" />
    </span>
    <span class="grid flex-1 place-items-center" :style="{ backgroundColor: darkBg }">
      <span class="rounded-full" :class="dotClass" :style="darkAccent" />
    </span>
  </span>
</template>
