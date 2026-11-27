<script setup lang="ts">
// The Marketplace side panel: the community widget catalogue, graduated out of the
// widgets panel's old Marketplace tab into a top-level panel of its own (right after
// Community in the header strip). The panel is only the shell — header, the
// Browse / Store views, close; the catalogue owns its filters, paging and install
// actions, and MyListings owns the ledger.
//
// Store — YOUR side of the marketplace: listings, purchases, royalties — was a
// top-level panel of its own until 2026-11-01; it is the second view here now, so
// the shop and your ledger share one place in the header strip. There is NO tab for
// it (2026-11-02): browsing is the panel's job, so the Store is a bag button in the
// title bar, and while it is showing the title bar wears a back arrow to the shelf
// instead.
//
// The tab row under the title bar is for the two things there are to BROWSE: the
// community's catalogue, and Templates — the official ready-made widgets, the same
// tab the phone app's marketplace has (MarketplaceTemplatesShelf). It gives way to
// the Store like the rest of the shop does.
//
// Every body is mounted only while the panel is open, so browsing costs its RPCs
// on open (as the tab did on tab switch) instead of on every app boot, and the
// ledger's three queries (listings, orders, royalty receipts) likewise. Reopening
// reloads, which is also what keeps a ledger from showing yesterday's sales count.
const { marketplaceOpen, marketplaceView: view, openMarketItem } = useMarketplacePanel()
const { t } = useI18n({ useScope: 'global' })
const { widthFor, overlayActive, panelResizable, isResizing } = usePanelBehavior()
const { isPanelExpanded } = usePanelExpand()
// A page of the app shell (/marketplace) instead of a side panel — see usePanelPage.
const { page: pagePanel, columnClass: pageColumnClass } = usePanelPage()
// Two columns once the column is wide enough — page, maximized or dragged wide (usePanelWide).
const { el: panelColumn, wide: panelWide } = usePanelWide()
/** On screen: open as a side panel, or always as a page. */
const marketplaceOpenShown = computed(() => pagePanel || marketplaceOpen.value)
// Maximized: this panel's column is lifted into a fullscreen sheet over the app
// (see `.chrome-panel-expanded`). Same DOM, repositioned — never a remount.
const expanded = computed(() => !pagePanel && marketplaceOpen.value && isPanelExpanded('marketplace'))
const panelInfo = usePanelInfoMenu('marketplace')

const browseTabs = computed(() => [
  { value: 'browse', label: t('marketplace.views.browse'), icon: 'i-lucide-store' },
  { value: 'templates', label: t('marketplace.views.templates'), icon: 'i-lucide-layout-template' }
])
function pickTab(next: string | null) {
  if (next === 'browse' || next === 'templates') view.value = next
}

// The Store body exposes its refresh, which the title bar wears while that view
// is showing — chrome, not content.
const ledger = ref<{ refresh: () => void, loading: boolean } | null>(null)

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
    :class="pagePanel ? 'w-full bg-transparent' : [
      !expanded && overlayActive ? 'bg-default/80 backdrop-blur' : 'bg-default',
      marketplaceOpen ? 'border-l border-default' : '',
      'transition-[background-color,backdrop-filter] duration-200 ease-out',
      isResizing ? '' : 'transition-[width] duration-200 ease-out'
    ]"
    :style="pagePanel ? undefined : { width: marketplaceOpen ? widthFor('marketplace') + 'px' : '0px' }"
    @contextmenu.prevent="panelInfo.onContextMenu"
  >
    <UiPanelResizeHandle v-if="panelResizable && !expanded && !pagePanel" :panel-id="'marketplace'" />
    <UiPanelInfoMenu :panel-id="'marketplace'" />
    <div
      class="flex flex-col"
      ref="panelColumn"
      :class="[expanded ? 'chrome-panel-expanded' : ['h-full', pageColumnClass], { 'panel-wide': panelWide }]"
      :style="expanded || pagePanel ? undefined : { width: widthFor('marketplace') + 'px' }"
    >
      <header class="chrome-panel-header">
        <div v-if="view === 'store'" class="flex min-w-0 items-center gap-1">
          <UTooltip :text="t('marketplace.views.backToBrowse')">
            <UButton
              icon="i-lucide-arrow-left"
              color="neutral"
              variant="ghost"
              size="xs"
              square
              :aria-label="t('marketplace.views.browse')"
              @click="view = 'browse'"
            />
          </UTooltip>
          <UIcon name="i-lucide-shopping-bag" class="size-4 shrink-0 text-muted" />
          <span class="truncate text-sm font-semibold text-highlighted">{{ t('marketplace.views.store') }}</span>
        </div>
        <UiPanelTitle v-else icon="i-lucide-store" :title="$t('marketplace.title')" panel-id="marketplace" />
        <div class="flex items-center gap-1">
          <UTooltip v-if="view !== 'store'" :text="t('marketplace.views.openStore')">
            <UButton
              icon="i-lucide-shopping-bag"
              color="neutral"
              variant="ghost"
              size="xs"
              square
              :aria-label="t('marketplace.views.store')"
              @click="view = 'store'"
            />
          </UTooltip>
          <UTooltip v-if="view === 'store'" :text="t('marketplace.store.refresh')">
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
          <UiPanelExpandButton :panel-id="'marketplace'" />
          <UButton
            v-if="!pagePanel"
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

      <!-- Catalogue / Templates. Not while the Store is showing: that view has its
           own shelf tabs, and the arrow in the title bar is the way back. -->
      <UiPanelTabs
        v-if="marketplaceOpen && view !== 'store'"
        :model-value="view"
        :items="browseTabs"
        data-testid="marketplace-tabs"
        @update:model-value="pickTab"
      />

      <!-- What is happening in the marketplace right now: publications, installs and
           forks, streaming in. Mounted only while the panel is open, like the
           catalogue, so it costs nothing on boot. Browse only — it is about the
           shop, not your ledger. -->
      <section v-if="marketplaceOpenShown && view === 'browse'" class="panel-page-aside flex shrink-0 flex-col">
        <!-- Same disclosure as the Account panel's switcher and the Connectors panel's
             connected shelf: a subheader row, a small uppercase title with a turning
             chevron, and the live dot where those put their count. -->
        <UiPanelSubheader class="marketplace-live-subheader !items-center">
          <button
            type="button"
            class="flex h-4 w-full min-w-0 items-center justify-between gap-2 rounded-lg px-2 text-left transition-colors hover:bg-elevated/50"
            :aria-expanded="liveOpen"
            @click="liveOpen = !liveOpen"
          >
            <span class="flex min-w-0 items-center gap-1 px-2">
              <UIcon
                name="i-lucide-chevron-down"
                class="size-3 shrink-0 text-dimmed transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
                :class="liveOpen ? 'rotate-0' : '-rotate-90'"
              />
              <span class="text-[10px] font-semibold uppercase tracking-wide text-dimmed">
                {{ t('marketplace.activity.live') }}
              </span>
            </span>
            <span class="marketplace-live-dot" aria-hidden="true" />
          </button>
        </UiPanelSubheader>
        <div
          class="marketplace-live-slot"
          :class="{ 'marketplace-live-slot--open': liveOpen }"
          :aria-hidden="!liveOpen"
        >
          <div class="marketplace-live-slot-inner">
            <div class="marketplace-live-body border-b border-default px-1 py-1.5">
              <div class="marketplace-live-scroll max-h-48 overflow-y-auto">
                <MarketplaceActivityFeed dense asset-kind="widget" :limit="12" @open="openMarketItem" />
              </div>
            </div>
          </div>
        </div>
      </section>

      <div class="panel-page-body panel-page-main min-h-0 flex-1 overflow-hidden">
        <template v-if="marketplaceOpenShown">
          <MarketplaceCatalogue v-if="view === 'browse'" @scroll="onCatalogueScroll" />
          <MarketplaceTemplatesShelf v-else-if="view === 'templates'" />
          <!-- The ledger is a full-height column of its own (shelf tabs, then one
               scroller per shelf), so the panel hands it the height and stays out. -->
          <MarketplaceMyListings v-else ref="ledger" class="h-full" />
        </template>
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

/* Disclosure toggle is not a tab strip — keep the chrome rule, drop the primary glow
   (same override as the Account switcher and the Connectors connected shelf). */
:deep(.marketplace-live-subheader) {
  border-bottom-color: var(--ui-border);
  box-shadow: none;
}

/* Jump-free disclosure: 0fr → 1fr animates row height (the AccountSwitcher /
   ConnectedShelf recipe), so auto-collapse on catalogue scroll glides instead of
   snapping the shelf. */
.marketplace-live-slot {
  display: grid;
  grid-template-rows: 0fr;
  opacity: 0;
  pointer-events: none;
  transition:
    grid-template-rows 0.34s cubic-bezier(0.22, 1, 0.36, 1),
    opacity 0.22s ease;
}
.marketplace-live-slot--open {
  grid-template-rows: 1fr;
  opacity: 1;
  pointer-events: auto;
}
.marketplace-live-slot-inner {
  min-height: 0;
  overflow: hidden;
}
.marketplace-live-body {
  transform: translateY(-6px);
  transition: transform 0.34s cubic-bezier(0.22, 1, 0.36, 1);
}
.marketplace-live-slot--open .marketplace-live-body {
  transform: translateY(0);
}

@media (prefers-reduced-motion: reduce) {
  .marketplace-live-dot {
    animation: none;
    opacity: 0.9;
  }
  .marketplace-live-slot,
  .marketplace-live-body {
    transition: none;
  }
}
</style>
