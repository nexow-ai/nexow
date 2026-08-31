<script setup lang="ts">
// The Store side panel — your marketplace ledger: what you have listed, what it
// earned, what you have bought, and royalties from other people's remakes. Used
// to be Account → Store; it is a top-level panel now so it can sit open BESIDE
// the catalogue it is about, which is the one arrangement the account sheet made
// impossible.
//
// The shell owns the chrome: title bar, the two actions that are chrome rather
// than content (refresh the ledger, jump to the catalogue), and WHEN the body may
// exist. The body (MarketplaceMyListings) owns the shelves and every fetch.
const { t } = useI18n({ useScope: 'global' })
const { storeOpen } = useStorePanel()
const { openMarketplace } = useMarketplacePanel()
const { widthFor, overlayActive, panelResizable, isResizing } = usePanelBehavior()
const { isPanelExpanded } = usePanelExpand()
// Maximized: this panel's column is lifted into a fullscreen sheet over the app
// (see `.chrome-panel-expanded`). Same DOM, repositioned — never a remount.
const expanded = computed(() => storeOpen.value && isPanelExpanded('store'))
const panelInfo = usePanelInfoMenu('store')

// Mounted only while the panel is open, like MarketplacePanel's catalogue: three
// Supabase queries (listings, orders, royalty receipts) that a panel nobody opened
// must not pay for at boot. Reopening reloads, which is also what keeps a ledger
// from showing yesterday's sales count.
const ledger = ref<{ refresh: () => void, loading: boolean } | null>(null)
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
          <UTooltip :text="t('marketplace.store.browse')">
            <UButton
              icon="i-lucide-store"
              color="neutral"
              variant="ghost"
              size="xs"
              square
              :aria-label="t('marketplace.store.browse')"
              @click="openMarketplace()"
            />
          </UTooltip>
          <UTooltip :text="t('marketplace.store.refresh')">
            <UButton
              icon="i-lucide-refresh-cw"
              color="neutral"
              variant="ghost"
              size="xs"
              square
              :loading="ledger?.loading === true"
              :aria-label="t('marketplace.store.refresh')"
              @click="ledger?.refresh()"
            />
          </UTooltip>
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

      <!-- The ledger is a full-height column of its own (shelf tabs, then one
           scroller per shelf), so the panel hands it the height and stays out. -->
      <div class="min-h-0 flex-1 overflow-hidden">
        <MarketplaceMyListings v-if="storeOpen" ref="ledger" class="h-full" />
      </div>
    </div>
  </aside>
</template>
