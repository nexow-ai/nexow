<script setup lang="ts">
// The Marketplace side panel: the community widget catalogue, graduated out of the
// widgets panel's old Marketplace tab into a top-level panel of its own (right after
// Community in the header strip). The panel is only the shell — header + close; the
// catalogue owns its filters, paging and install actions.
//
// The body is mounted only while the panel is open, so browsing costs its RPCs on
// open (as the tab did on tab switch) instead of on every app boot.
const { marketplaceOpen } = useMarketplacePanel()
const { widthFor, overlayActive, panelResizable, isResizing } = usePanelBehavior()
const panelInfo = usePanelInfoMenu('marketplace')
</script>

<template>
  <aside
    class="relative h-full shrink-0 overflow-hidden"
    :class="[
      overlayActive ? 'bg-default/80 backdrop-blur' : 'bg-default',
      marketplaceOpen ? 'border-l border-default' : '',
      'transition-[background-color,backdrop-filter] duration-200 ease-out',
      isResizing ? '' : 'transition-[width] duration-200 ease-out'
    ]"
    :style="{ width: marketplaceOpen ? widthFor('marketplace') + 'px' : '0px' }"
    @contextmenu.prevent="panelInfo.onContextMenu"
  >
    <UiPanelResizeHandle v-if="panelResizable" :panel-id="'marketplace'" />
    <UiPanelInfoMenu :panel-id="'marketplace'" />
    <div class="flex h-full flex-col" :style="{ width: widthFor('marketplace') + 'px' }">
      <header class="chrome-panel-header">
        <div class="flex items-center gap-2">
          <UIcon name="i-lucide-store" class="size-4 text-muted" />
          <span class="text-sm font-semibold text-highlighted">{{ $t('marketplace.title') }}</span>
        </div>
        <UButton
          icon="i-lucide-x"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :aria-label="$t('marketplace.close')"
          @click="marketplaceOpen = false"
        />
      </header>

      <div class="min-h-0 flex-1 overflow-hidden">
        <MarketplaceCatalogue v-if="marketplaceOpen" />
      </div>
    </div>
  </aside>
</template>
