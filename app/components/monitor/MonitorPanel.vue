<script setup lang="ts">
// The Monitor side panel — real-time consumption of the app and the dashboard:
// main-thread load, memory, network, and a per-widget breakdown fed by the same
// probes the widget Stats tab reads.
//
// The shell owns the chrome (title bar, expand, close) and WHEN the body may
// exist: the body starts the app-level sampler on mount, so it is v-if'd on the
// open flag — a panel nobody opened must not run observers and a rAF loop at
// boot (the PanelStack warm-up mounts every panel).
const { t } = useI18n({ useScope: 'global' })
const { monitorOpen } = useMonitorPanel()
const { widthFor, overlayActive, panelResizable, isResizing } = usePanelBehavior()
const { isPanelExpanded } = usePanelExpand()
// Maximized: this panel's column is lifted into a fullscreen sheet over the app
// (see `.chrome-panel-expanded`). Same DOM, repositioned — never a remount.
const expanded = computed(() => monitorOpen.value && isPanelExpanded('monitor'))
const panelInfo = usePanelInfoMenu('monitor')
</script>

<template>
  <aside
    class="relative h-full shrink-0 overflow-hidden"
    :class="[
      !expanded && overlayActive ? 'bg-default/80 backdrop-blur' : 'bg-default',
      monitorOpen ? 'border-l border-default' : '',
      'transition-[background-color,backdrop-filter] duration-200 ease-out',
      isResizing ? '' : 'transition-[width] duration-200 ease-out'
    ]"
    :style="{ width: monitorOpen ? widthFor('monitor') + 'px' : '0px' }"
    @contextmenu.prevent="panelInfo.onContextMenu"
  >
    <UiPanelResizeHandle v-if="panelResizable && !expanded" panel-id="monitor" />
    <UiPanelInfoMenu panel-id="monitor" />
    <div
      class="flex flex-col"
      :class="expanded ? 'chrome-panel-expanded' : 'h-full'"
      :style="expanded ? undefined : { width: widthFor('monitor') + 'px' }"
    >
      <header class="chrome-panel-header">
        <div class="flex items-center gap-2">
          <UIcon name="i-lucide-activity" class="size-4 text-muted" />
          <span class="text-sm font-semibold text-highlighted">{{ t('monitor.title') }}</span>
        </div>
        <div class="flex items-center gap-1">
          <UiPanelExpandButton :panel-id="'monitor'" />
          <UButton
            icon="i-lucide-x"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="t('monitor.close')"
            @click="monitorOpen = false"
          />
        </div>
      </header>

      <!-- The body is a full-height column of its own (one scroller of
           sections); the panel hands it the height and stays out. -->
      <div class="min-h-0 flex-1 overflow-hidden">
        <MonitorBody v-if="monitorOpen" class="h-full" />
      </div>
    </div>
  </aside>
</template>
