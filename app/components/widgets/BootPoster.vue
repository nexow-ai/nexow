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
      <div class="widget-poster__veil absolute inset-0" />
    </div>
    <!-- The mark is decoration; the announcement below is the accessible one, because
         a live region reads its TEXT and the mark has none. -->
    <div class="absolute inset-0 grid place-items-center" aria-hidden="true">
      <ThemesActiveLoader :size="26" :label="spoken" />
    </div>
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

/* The loader has to stay legible over an arbitrary render — a white chart, a dark
   map, a photo — so the heavy tint is a small puck directly BEHIND the mark, where
   the contrast actually has to hold. A single wide gradient cannot do this job: its
   strong end lands in the corners, which is where nothing is drawn. The flat wash on
   top of it is what makes the whole thing read as a still rather than as the widget.
   Tinted toward the theme's own background so the cover belongs to whatever theme is
   active, rather than to black or white. */
.widget-poster__veil {
  background:
    radial-gradient(
      circle 52px at 50% 50%,
      color-mix(in oklch, var(--ui-bg) 62%, transparent) 0%,
      color-mix(in oklch, var(--ui-bg) 34%, transparent) 60%,
      transparent 100%
    ),
    linear-gradient(
      color-mix(in oklch, var(--ui-bg) 24%, transparent),
      color-mix(in oklch, var(--ui-bg) 24%, transparent)
    );
}
</style>
