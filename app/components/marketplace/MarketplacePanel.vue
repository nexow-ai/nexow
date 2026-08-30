<script setup lang="ts">
// The Marketplace side panel: the community widget catalogue, graduated out of the
// widgets panel's old Marketplace tab into a top-level panel of its own (right after
// Community in the header strip). The panel is only the shell — header + close; the
// catalogue owns its filters, paging and install actions.
//
// The body is mounted only while the panel is open, so browsing costs its RPCs on
// open (as the tab did on tab switch) instead of on every app boot.
const { marketplaceOpen, openMarketItem } = useMarketplacePanel()
const { widthFor, overlayActive, panelResizable, isResizing } = usePanelBehavior()
const { isPanelExpanded } = usePanelExpand()
// Maximized: this panel's column is lifted into a fullscreen sheet over the app
// (see `.chrome-panel-expanded`). Same DOM, repositioned — never a remount.
const expanded = computed(() => marketplaceOpen.value && isPanelExpanded('marketplace'))
const panelInfo = usePanelInfoMenu('marketplace')

// The live strip sits ABOVE the catalogue rather than inside it, because it is not a
// tab: what is happening right now is true whichever kind you are browsing. Collapsed
// state persists — someone who never wants it should only have to say so once.
const liveOpen = usePersistedBooleanState('nexow-marketplace-live-open', true)

// Browsing the shelf is the job; the live strip is ambient. The first scroll into
// the catalogue folds it away so cards get the height back — same soft 0fr→1fr
// glide the rest of the app uses for disclosures.
function onCatalogueScroll(event: Event) {
  if (!liveOpen.value) return
  const el = event.target as HTMLElement | null
  if (!el || el.scrollTop < 1) return
  liveOpen.value = false
}
</script>

<template>
  <aside
    class="relative h-full shrink-0 overflow-hidden"
    :class="[
      !expanded && overlayActive ? 'bg-default/80 backdrop-blur' : 'bg-default',
      marketplaceOpen ? 'border-l border-default' : '',
      'transition-[background-color,backdrop-filter] duration-200 ease-out',
      isResizing ? '' : 'transition-[width] duration-200 ease-out'
    ]"
    :style="{ width: marketplaceOpen ? widthFor('marketplace') + 'px' : '0px' }"
    @contextmenu.prevent="panelInfo.onContextMenu"
  >
    <UiPanelResizeHandle v-if="panelResizable && !expanded" :panel-id="'marketplace'" />
    <UiPanelInfoMenu :panel-id="'marketplace'" />
    <div
      class="flex flex-col"
      :class="expanded ? 'chrome-panel-expanded' : 'h-full'"
      :style="expanded ? undefined : { width: widthFor('marketplace') + 'px' }"
    >
      <header class="chrome-panel-header">
        <div class="flex items-center gap-2">
          <UIcon name="i-lucide-store" class="size-4 text-muted" />
          <span class="text-sm font-semibold text-highlighted">{{ $t('marketplace.title') }}</span>
        </div>
        <div class="flex items-center gap-1">
          <UiPanelExpandButton :panel-id="'marketplace'" />
          <UButton
            icon="i-lucide-x"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="$t('marketplace.close')"
            @click="marketplaceOpen = false"
          />
        </div>
      </header>

      <!-- What is happening in the marketplace right now: publications, installs and
           forks, streaming in. Mounted only while the panel is open, like the
           catalogue, so it costs nothing on boot. -->
      <section v-if="marketplaceOpen" class="shrink-0 border-b border-default">
        <button
          type="button"
          class="flex w-full items-center gap-1.5 px-3 py-1.5 text-left text-[11px] font-semibold text-muted transition-colors hover:text-highlighted"
          :aria-expanded="liveOpen"
          @click="liveOpen = !liveOpen"
        >
          <UIcon
            :name="liveOpen ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'"
            class="size-3.5 shrink-0"
          />
          <span class="marketplace-live-dot" aria-hidden="true" />
          {{ $t('marketplace.activity.live') }}
        </button>
        <div
          class="marketplace-live-slot"
          :class="{ 'marketplace-live-slot--open': liveOpen }"
        >
          <div class="marketplace-live-slot-inner">
            <div class="max-h-48 overflow-y-auto px-1 pb-1.5">
              <MarketplaceActivityFeed dense :limit="12" @open="openMarketItem" />
            </div>
          </div>
        </div>
      </section>

      <div class="min-h-0 flex-1 overflow-hidden">
        <MarketplaceCatalogue v-if="marketplaceOpen" @scroll="onCatalogueScroll" />
      </div>
    </div>
  </aside>
</template>

<style scoped>
/* The same pulsing dot the listing page uses for presence — one visual language for
   "this is live", so the strip reads as a stream rather than a stale list. */
.marketplace-live-dot {
  height: 5px;
  width: 5px;
  flex-shrink: 0;
  border-radius: 9999px;
  background: var(--ui-primary);
  animation: marketplace-live-pulse 2s ease-in-out infinite;
}

@keyframes marketplace-live-pulse {
  0%, 100% { opacity: 0.45; transform: scale(0.85); }
  50% { opacity: 1; transform: scale(1); }
}

/* Jump-free disclosure: 0fr → 1fr animates row height (same recipe as PlansTab /
   AccountSwitcher / AgentsHarnessDrawer), so auto-collapse on catalogue scroll
   glides instead of snapping the shelf. */
.marketplace-live-slot {
  display: grid;
  grid-template-rows: 0fr;
  opacity: 0;
  transition:
    grid-template-rows 0.34s cubic-bezier(0.22, 1, 0.36, 1),
    opacity 0.22s ease;
}
.marketplace-live-slot--open {
  grid-template-rows: 1fr;
  opacity: 1;
}
.marketplace-live-slot-inner {
  min-height: 0;
  overflow: hidden;
}

@media (prefers-reduced-motion: reduce) {
  .marketplace-live-dot {
    animation: none;
    opacity: 0.9;
  }
  .marketplace-live-slot {
    transition: none;
  }
}
</style>
