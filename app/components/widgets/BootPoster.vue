<script setup lang="ts">
// What a widget box shows before the widget itself: its own last rendered still,
// under a skeleton sheen that pulses or holds still with Themes → Loader.
//
// One component for two moments that must look identical, or the handoff between them
// would blink — the window where View.vue is still reading the widget's code (no
// runtime yet), and the window where Runtime.vue has one but its sandbox has not
// painted. Same ground, same image, same loader, same place.
//
// With no still it is a plain skeleton block, so a widget that has never been
// captured loads like every other placeholder in the app.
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
  /**
   * Announce nothing. A widget box can raise two covers in a row — View's, while it
   * reads the code, then the runtime's — and they are deliberately identical, so
   * without this the same string is spoken twice per widget on a screen full of them.
   * The pre-code cover is the shorter of the two, so it is the one that stays quiet.
   */
  decorative?: boolean
}>(), { poster: null, decorative: false })

const { t } = useI18n()
const colorMode = useColorMode()
const dark = computed(() => colorMode.value === 'dark')
const spoken = computed(() => props.label ?? t('widget.booting'))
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
    </div>
    <!-- The sheen doubles as the veil that makes a still read as a picture. A plain div,
         not USkeleton: that one is role="alert", and a canvas full of booting widgets
         must not announce each one — the status below is the accessible one. -->
    <div
      data-widget-skeleton
      class="nexow-skeleton absolute inset-0 animate-pulse"
      :class="props.poster ? 'bg-elevated/40' : 'bg-elevated'"
      aria-hidden="true"
    />
    <span v-if="!props.decorative" class="sr-only" role="status" aria-live="polite">{{ spoken }}</span>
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
</style>
