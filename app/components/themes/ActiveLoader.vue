<script setup lang="ts">
// The loading indicator for anything the app makes you wait for INSIDE the app: it
// draws the loader style the user picked for the boot splash, in the colors that
// splash resolves to, so a widget booting looks like the app booting.
//
// Reads the GATED prefs (a lapsed subscriber gets the free ring back) and the boot
// splash's own color resolution, which falls back to the theme accent.
import { computed } from 'vue'
import { resolveBootSplashColors } from '~/composables/settings/useAppearance'

const props = withDefaults(defineProps<{
  /** Diameter of the mark, in px — the rest of it scales from this. */
  size?: number
  /** Screen-reader label; defaults to a plain "Loading…". */
  label?: string
}>(), { size: 24 })

const { t } = useI18n()
const { effectivePrefs, activeKey } = useAppearance()

const fill = computed(() => resolveBootSplashColors(effectivePrefs.value, activeKey.value).fill)
</script>

<template>
  <span
    class="inline-flex items-center justify-center"
    role="status"
    aria-live="polite"
    :aria-label="props.label ?? t('common.loading')"
  >
    <ThemesLoaderMark :loader="effectivePrefs.splashLoader" :fill="fill" :size="size" />
  </span>
</template>
