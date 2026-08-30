<script setup lang="ts">
// The Reputation side panel — points, level and the achievement badge wall,
// computed client-side from your own activity (useReputation). Used to be
// Account → Reputation; it is a top-level panel now so a badge toast or the
// profile strip can open the wall without evicting whatever account tab you were
// on. The body is AccountReputationTab, unchanged and still its own component:
// it is the same surface Account rendered, only in its own column.
const { t } = useI18n({ useScope: 'global' })
const { reputationOpen } = useReputationPanel()
const { widthFor, overlayActive, panelResizable, isResizing } = usePanelBehavior()
const { isPanelExpanded } = usePanelExpand()
// Maximized: this panel's column is lifted into a centred sheet over the app
// (see `.chrome-panel-expanded`). Same DOM, repositioned — never a remount.
const expanded = computed(() => reputationOpen.value && isPanelExpanded('reputation'))
const panelInfo = usePanelInfoMenu('reputation')
</script>

<template>
  <aside
    class="relative h-full shrink-0 overflow-hidden"
    :class="[
      !expanded && overlayActive ? 'bg-default/80 backdrop-blur' : 'bg-default',
      reputationOpen ? 'border-l border-default' : '',
      'transition-[background-color,backdrop-filter] duration-200 ease-out',
      isResizing ? '' : 'transition-[width] duration-200 ease-out'
    ]"
    :style="{ width: reputationOpen ? widthFor('reputation') + 'px' : '0px' }"
    @contextmenu.prevent="panelInfo.onContextMenu"
  >
    <UiPanelResizeHandle v-if="panelResizable && !expanded" panel-id="reputation" />
    <UiPanelInfoMenu panel-id="reputation" />
    <div
      class="flex flex-col"
      :class="expanded ? 'chrome-panel-expanded' : 'h-full'"
      :style="expanded ? undefined : { width: widthFor('reputation') + 'px' }"
    >
      <header class="chrome-panel-header">
        <div class="flex items-center gap-2">
          <UIcon name="i-lucide-award" class="size-4 text-muted" />
          <span class="text-sm font-semibold text-highlighted">{{ t('account.tabReputation') }}</span>
        </div>
        <div class="flex items-center gap-1">
          <UiPanelExpandButton :panel-id="'reputation'" />
          <UButton
            icon="i-lucide-x"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="t('account.reputation.close')"
            @click="reputationOpen = false"
          />
        </div>
      </header>

      <!-- The tab body owns its own inner padding; the column owns the scroll. -->
      <div class="min-h-0 flex-1 overflow-y-auto p-2">
        <AccountReputationTab />
      </div>
    </div>
  </aside>
</template>
