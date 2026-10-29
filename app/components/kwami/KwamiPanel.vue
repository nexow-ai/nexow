<script setup lang="ts">
// The Kwami side panel — a live 3D companion from the npm `kwami` library, and the
// controls that shape it (preset, skin, colors, shape, surface, spin).
//
// The shell owns the chrome (title bar, expand, close) and WHEN the body may
// exist: the body creates a WebGL context and drives a requestAnimationFrame loop
// for as long as it is mounted, so it is v-if'd on the open flag — a panel nobody
// opened must not hold a GL context or paint frames at boot (the PanelStack
// warm-up mounts every panel). Same stance MonitorPanel takes with its sampler.
import { KWAMI_ICON } from '~/composables/ui-chrome/useKwamiPanel'

const { t } = useI18n({ useScope: 'global' })
const { kwamiOpen } = useKwamiPanel()
const { widthFor, overlayActive, panelResizable, isResizing } = usePanelBehavior()
const { isPanelExpanded } = usePanelExpand()
// Maximized: this panel's column is lifted into a fullscreen sheet over the app
// (see `.chrome-panel-expanded`). Same DOM, repositioned — never a remount, which
// matters more here than elsewhere: a remount would drop the GL context.
const expanded = computed(() => kwamiOpen.value && isPanelExpanded('kwami'))
const panelInfo = usePanelInfoMenu('kwami')
</script>

<template>
  <aside
    class="relative h-full shrink-0 overflow-hidden"
    :class="[
      !expanded && overlayActive ? 'bg-default/80 backdrop-blur' : 'bg-default',
      kwamiOpen ? 'border-l border-default' : '',
      'transition-[background-color,backdrop-filter] duration-200 ease-out',
      isResizing ? '' : 'transition-[width] duration-200 ease-out'
    ]"
    :style="{ width: kwamiOpen ? widthFor('kwami') + 'px' : '0px' }"
    @contextmenu.prevent="panelInfo.onContextMenu"
  >
    <UiPanelResizeHandle v-if="panelResizable && !expanded" panel-id="kwami" />
    <UiPanelInfoMenu panel-id="kwami" />
    <div
      class="flex flex-col"
      :class="expanded ? 'chrome-panel-expanded' : 'h-full'"
      :style="expanded ? undefined : { width: widthFor('kwami') + 'px' }"
    >
      <header class="chrome-panel-header">
        <div class="flex items-center gap-2">
          <UIcon :name="KWAMI_ICON" class="size-4 text-muted" />
          <span class="text-sm font-semibold text-highlighted">{{ t('kwami.title') }}</span>
        </div>
        <div class="flex items-center gap-1">
          <UiPanelExpandButton :panel-id="'kwami'" />
          <UButton
            icon="i-lucide-x"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="t('kwami.close')"
            @click="kwamiOpen = false"
          />
        </div>
      </header>

      <!-- The body lays itself out (the canvas on top and one scroller of control
           sections under it; side by side when maximized); the panel hands it the
           height and the expanded flag and stays out. -->
      <div class="min-h-0 flex-1 overflow-hidden">
        <KwamiBody v-if="kwamiOpen" class="h-full" :expanded="expanded" />
      </div>
    </div>
  </aside>
</template>
