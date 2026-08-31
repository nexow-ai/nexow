<script setup lang="ts">
// The Reputation side panel — points, level and the achievement badge wall,
// computed client-side from your own activity (useReputation). Used to be
// Account → Reputation; it is a top-level panel now so a badge toast or the
// profile strip can open the wall without evicting whatever account tab you were
// on.
//
// The shell owns the chrome only: the title bar, its refresh button, and WHEN the
// body may exist. The body (AccountReputationTab) owns the score header, the
// Badges/History shelves and every fetch behind them.
const { t } = useI18n({ useScope: 'global' })
const { reputationOpen } = useReputationPanel()
const { widthFor, overlayActive, panelResizable, isResizing } = usePanelBehavior()
const { isPanelExpanded } = usePanelExpand()
// Maximized: this panel's column is lifted into a fullscreen sheet over the app
// (see `.chrome-panel-expanded`). Same DOM, repositioned — never a remount.
const expanded = computed(() => reputationOpen.value && isPanelExpanded('reputation'))
const panelInfo = usePanelInfoMenu('reputation')

// Mounted only while the panel is open, like MarketplacePanel's catalogue: the
// wall is a Supabase fan-out (posts, follows, comments, boards, bots) plus the
// notice log, and a panel nobody opened must not pay for any of it at boot.
// Reopening reloads, which is also how the wall stays honest about a badge that
// was earned while it was closed.
const wall = ref<{ refresh: () => void, loading: boolean } | null>(null)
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
          <UTooltip :text="t('account.reputation.refresh')">
            <UButton
              icon="i-lucide-refresh-cw"
              color="neutral"
              variant="ghost"
              size="xs"
              square
              :loading="wall?.loading === true"
              :aria-label="t('account.reputation.refresh')"
              @click="wall?.refresh()"
            />
          </UTooltip>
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

      <!-- The body is a full-height column of its own (pinned score header, shelf
           tabs, one scroller), so the panel hands it the height and stays out. -->
      <div class="min-h-0 flex-1 overflow-hidden">
        <AccountReputationTab v-if="reputationOpen" ref="wall" />
      </div>
    </div>
  </aside>
</template>
