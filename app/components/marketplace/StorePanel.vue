<script setup lang="ts">
// The Store side panel — your marketplace ledger: what you have listed, what it
// earned, what you have bought, and royalties from other people's remakes. Used
// to be Account → Store; it is a top-level panel now so it can sit open BESIDE
// the catalogue it is about, which is the one arrangement the account sheet made
// impossible. The body is MarketplaceMyListings, unchanged.
const { t } = useI18n({ useScope: 'global' })
const { storeOpen } = useStorePanel()
const { widthFor, overlayActive, panelResizable, isResizing } = usePanelBehavior()
const { isPanelExpanded } = usePanelExpand()
// Maximized: this panel's column is lifted into a centred sheet over the app
// (see `.chrome-panel-expanded`). Same DOM, repositioned — never a remount.
const expanded = computed(() => storeOpen.value && isPanelExpanded('store'))
const panelInfo = usePanelInfoMenu('store')
</script>

<template>
  <aside
    class="relative h-full shrink-0 overflow-hidden"
    :class="[
      !expanded && overlayActive ? 'bg-default/80 backdrop-blur' : 'bg-default',
      storeOpen ? 'border-l border-default' : '',
      'transition-[background-color,backdrop-filter] duration-200 ease-out',
      isResizing ? '' : 'transition-[width] duration-200 ease-out'
    ]"
    :style="{ width: storeOpen ? widthFor('store') + 'px' : '0px' }"
    @contextmenu.prevent="panelInfo.onContextMenu"
  >
    <UiPanelResizeHandle v-if="panelResizable && !expanded" panel-id="store" />
    <UiPanelInfoMenu panel-id="store" />
    <div
      class="flex flex-col"
      :class="expanded ? 'chrome-panel-expanded' : 'h-full'"
      :style="expanded ? undefined : { width: widthFor('store') + 'px' }"
    >
      <header class="chrome-panel-header">
        <div class="flex items-center gap-2">
          <UIcon name="i-lucide-shopping-bag" class="size-4 text-muted" />
          <span class="text-sm font-semibold text-highlighted">{{ t('account.tabStore') }}</span>
        </div>
        <div class="flex items-center gap-1">
          <UiPanelExpandButton :panel-id="'store'" />
          <UButton
            icon="i-lucide-x"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="t('marketplace.store.close')"
            @click="storeOpen = false"
          />
        </div>
      </header>

      <!-- The ledger owns its own scroll areas per shelf, so the column doesn't. -->
      <div class="min-h-0 flex-1 overflow-hidden">
        <MarketplaceMyListings class="h-full" />
      </div>
    </div>
  </aside>
</template>
