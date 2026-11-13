<script setup lang="ts">
// The frame of a side panel whose real component is not mounted yet: same column,
// same title bar, nothing behind it. PanelStack shows it the instant a COLD panel
// (never opened, not yet warmed) is opened, so the panel slides in on the same
// frame the open flag moves the canvas, the toolbar and the dock — instead of those
// moving first and the panel turning up once its code had downloaded and mounted.
// The real panel takes its place once the slide is done (and its code is in).
//
// Mirrors the panel roots' <aside> (see LibraryPanel.vue) so the swap does not
// move anything: the column, its border and its header sit exactly where the real
// panel will put them.
const props = defineProps<{
  panelId: string
  title: string
  icon: string
}>()

const { widthFor, overlayActive, isPanelOpen, setPanelOpen } = usePanelBehavior()
const open = computed(() => isPanelOpen(props.panelId))
</script>

<template>
  <aside
    class="relative h-full shrink-0 overflow-hidden"
    :class="[
      overlayActive ? 'bg-default/80 backdrop-blur' : 'bg-default',
      open ? 'border-l border-default' : ''
    ]"
    :style="{ width: open ? widthFor(panelId) + 'px' : '0px' }"
    :aria-busy="true"
  >
    <div class="flex h-full flex-col" :style="{ width: widthFor(panelId) + 'px' }">
      <header class="chrome-panel-header">
        <div class="flex min-w-0 items-center gap-2">
          <UIcon :name="icon" class="size-4 shrink-0 text-muted" />
          <span class="truncate text-sm font-semibold text-highlighted">{{ title }}</span>
        </div>
        <UButton
          icon="i-lucide-x"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :aria-label="$t('common.close')"
          @click="setPanelOpen(panelId, false)"
        />
      </header>
      <div class="flex min-h-0 flex-1 items-center justify-center">
        <!-- Only for a SLOW load (cold dev server, bad network): a panel whose code is
             in hand replaces this frame right after its 200ms slide, before the
             spinner would fade in, so a normal open never flashes it. -->
        <UIcon
          name="i-lucide-loader-circle"
          class="panel-placeholder-spinner size-5 text-dimmed"
          :aria-label="$t('common.loading')"
        />
      </div>
    </div>
  </aside>
</template>

<style scoped>
.panel-placeholder-spinner {
  opacity: 0;
  animation:
    panel-placeholder-in 200ms ease-out 400ms forwards,
    spin 1s linear infinite;
}

@keyframes panel-placeholder-in {
  to { opacity: 1; }
}

@media (prefers-reduced-motion: reduce) {
  .panel-placeholder-spinner {
    animation: panel-placeholder-in 0ms linear 400ms forwards;
  }
}
</style>
