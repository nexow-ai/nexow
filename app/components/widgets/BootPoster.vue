<script setup lang="ts">
// What a widget box shows before the widget itself: its own last rendered still,
// with the theme's loader on top of it.
//
// One component for two moments that must look identical, or the handoff between them
// would blink — the window where View.vue is still reading the widget's code (no
// runtime yet), and the window where Runtime.vue has one but its sandbox has not
// painted. Same ground, same image, same loader, same place.
//
// With no still it is exactly what the boot overlay has always been: `bg-default` and
// the loader, so a widget that has never been captured behaves as it does today.
//
// THE STILL IS DIMMED, and harder in dark mode, for two reasons. It has to read as a
// picture of the widget rather than as the widget — nothing here is live, and a user
// must not try to click it. And every preview captured before `pageBackground()` was
// fixed baked in a WHITE page (it read document.body, which this app never paints), so
// a dark-mode canvas is full of stills whose ground is the wrong colour; dimming turns
// a glaring white card into a soft ghost of the layout the widget will have.
const props = withDefaults(defineProps<{
  /** The stored preview to stand in for the widget, or null for the plain cover. */
  poster?: string | null
  /** Screen-reader label for the loader; defaults to the widget booting string. */
  label?: string
}>(), { poster: null })

const { t } = useI18n()
const colorMode = useColorMode()
const dark = computed(() => colorMode.value === 'dark')
</script>

<template>
  <div class="pointer-events-none absolute inset-0 bg-default">
    <!-- Tagged so a dashboard screenshot can leave it out: the shot over-paints each
         widget with its own capture, but a widget still booting has none, and a stale
         still silently substituted into an exported image is not the exporter's call
         to make (see rasterizeDashboardDom). -->
    <div v-if="props.poster" data-widget-poster class="absolute inset-0 overflow-hidden">
      <img
        :src="props.poster"
        alt=""
        aria-hidden="true"
        draggable="false"
        decoding="async"
        class="widget-poster__img size-full object-cover object-top"
        :class="dark ? 'widget-poster__img--dark' : ''"
      >
      <div class="widget-poster__veil absolute inset-0" />
    </div>
    <div class="absolute inset-0 grid place-items-center">
      <ThemesActiveLoader :size="26" :label="props.label ?? t('widget.booting')" />
    </div>
  </div>
</template>

<style scoped>
.widget-poster__img {
  opacity: 0.82;
}

/* See the header: light-baked stills over a dark canvas. */
.widget-poster__img--dark {
  opacity: 0.4;
  filter: saturate(0.8) brightness(0.72);
}

/* The loader has to stay legible over an arbitrary render — a white chart, a dark
   map, a photo. Tint toward the theme's own background rather than to black or white
   so the cover belongs to whatever theme is active. */
.widget-poster__veil {
  background: radial-gradient(
    120% 100% at 50% 45%,
    color-mix(in oklch, var(--ui-bg) 22%, transparent) 0%,
    color-mix(in oklch, var(--ui-bg) 58%, transparent) 100%
  );
}
</style>
