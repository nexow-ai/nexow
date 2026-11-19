<script setup lang="ts">
// "Add screens" is working — the canvas's answer while the examples are being BUILT.
//
// Browse examples closes its modal after a moment and carries on in the background:
// chunks download, widget docs are written and saved, and only then does a workspace
// join the layout (docs first, layout last — see useStarterPack). Until then there is
// no slot anywhere to draw a skeleton in, so the screen on display says what is on its
// way instead: a centred loader with the screens and widgets still to come, counting
// down as each workspace lands. Once widgets exist, DashboardSeedSkeletons takes over
// at their real slots.
//
// A status, not a dialog: pointer-transparent, so the screen underneath stays usable
// for the whole run. Rendered beside the canvas root (in the screen's own box), not
// inside the scroll content, so it stays centred on a scrolled or zoomed screen.
//
// The host only mounts it on the screen on display, so one run draws one loader.
const props = defineProps<{
  /** The screen is empty: sit above the add palette that owns its centre. */
  raised?: boolean
}>()

const { t } = useI18n({ useScope: 'global' })
const { progress } = useExampleSeedProgress()

const label = computed(() =>
  t('account.starterPack.adding', { screens: progress.value.screens, widgets: progress.value.widgets }, progress.value.screens)
)
</script>

<template>
  <Transition name="seed-progress">
    <div
      v-if="progress.running"
      data-seed-progress
      class="pointer-events-none absolute inset-0 z-[60] flex justify-center px-4"
      :class="props.raised ? 'items-start pt-[12vh]' : 'items-center'"
    >
      <div
        class="seed-progress__card flex max-w-full items-center gap-3 rounded-xl border border-default bg-elevated/95 px-4 py-3 shadow-lg backdrop-blur-sm"
        role="status"
        aria-live="polite"
      >
        <!-- The mark is decoration; the sentence next to it is the announcement. -->
        <span class="shrink-0" aria-hidden="true"><ThemesActiveLoader :size="22" /></span>
        <span class="min-w-0 text-sm text-highlighted">{{ label }}</span>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.seed-progress-enter-active,
.seed-progress-leave-active {
  transition: opacity 0.28s cubic-bezier(0.22, 1, 0.36, 1);
}

.seed-progress-enter-active .seed-progress__card,
.seed-progress-leave-active .seed-progress__card {
  transition: transform 0.28s cubic-bezier(0.22, 1, 0.36, 1);
}

.seed-progress-enter-from,
.seed-progress-leave-to {
  opacity: 0;
}

.seed-progress-enter-from .seed-progress__card {
  transform: translateY(8px) scale(0.98);
}

@media (prefers-reduced-motion: reduce) {
  .seed-progress-enter-active,
  .seed-progress-leave-active,
  .seed-progress-enter-active .seed-progress__card,
  .seed-progress-leave-active .seed-progress__card {
    transition: none !important;
  }

  .seed-progress-enter-from .seed-progress__card {
    transform: none;
  }
}
</style>
