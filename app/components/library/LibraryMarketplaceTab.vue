<script setup lang="ts">
// The widgets panel's Marketplace tab: the community widget catalogue, the official
// Templates, and the Store. It was a top-level side panel (2026-08 → 2026-12-06) and
// folded back into the widgets panel in the slot the Apps tab had; this is the old
// panel's body without its shell — the catalogue owns its filters, paging and install
// actions, and MyListings owns the ledger.
//
// Store — YOUR side of the marketplace: listings, purchases, royalties — has no tab
// of its own: browsing is the job, so the Store is a named button at the end of the
// Browse / Templates row, and while it is showing that row gives way to a back arrow
// to the shelf.
//
// Every body is mounted only while the tab is showing, so browsing costs its RPCs on
// open instead of on every app boot, and the ledger's three queries (listings,
// orders, royalty receipts) likewise. Reopening reloads, which is also what keeps a
// ledger from showing yesterday's sales count.
const { marketplaceView: view, openMarketItem } = useMarketplacePanel()
const { t } = useI18n({ useScope: 'global' })

const browseTabs = computed(() => [
  { value: 'browse', label: t('marketplace.views.browse'), icon: 'i-lucide-store' },
  { value: 'templates', label: t('marketplace.views.templates'), icon: 'i-lucide-layout-template' }
])
function pickTab(next: string | null) {
  if (next === 'browse' || next === 'templates') view.value = next
}

// The Store body exposes its refresh, which its row wears while that view is showing.
const ledger = ref<{ refresh: () => void, loading: boolean } | null>(null)

// The live strip sits ABOVE the catalogue rather than inside it, because it is not a
// shelf: what is happening right now is true whichever kind you are browsing. Collapsed
// state persists — someone who never wants it should only have to say so once.
const liveOpen = usePersistedBooleanState('nexow-marketplace-live-open', false)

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
  <div class="flex h-full min-h-0 flex-col">
    <UiPanelSubheader v-if="view === 'store'" class="!items-center">
      <div class="flex w-full min-w-0 items-center gap-1">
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
        <span class="min-w-0 flex-1 truncate text-sm font-semibold text-highlighted">{{ t('marketplace.views.store') }}</span>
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
      </div>
    </UiPanelSubheader>
    <UiPanelTabs
      v-else
      :model-value="view"
      :items="browseTabs"
      :flush="false"
      data-testid="marketplace-tabs"
      @update:model-value="pickTab"
    >
      <template #trailing>
        <!-- By name: a bag on its own said nothing about whose shop it opens. -->
        <UTooltip :text="t('marketplace.views.openStore')">
          <UButton
            icon="i-lucide-shopping-bag"
            :label="t('marketplace.views.store')"
            color="neutral"
            variant="subtle"
            size="xs"
            class="mb-1 shrink-0"
            :aria-label="t('marketplace.views.store')"
            data-testid="marketplace-open-store"
            @click="view = 'store'"
          />
        </UTooltip>
      </template>
    </UiPanelTabs>

    <!-- What is happening in the marketplace right now: publications, installs and
         forks, streaming in. Browse only — it is about the shop, not your ledger. -->
    <section v-if="view === 'browse'" class="flex shrink-0 flex-col">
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
            <div class="max-h-48 overflow-y-auto">
              <MarketplaceActivityFeed dense asset-kind="widget" :limit="12" @open="openMarketItem" />
            </div>
          </div>
        </div>
      </div>
    </section>

    <div class="min-h-0 flex-1 overflow-hidden">
      <MarketplaceCatalogue v-if="view === 'browse'" @scroll="onCatalogueScroll" />
      <MarketplaceTemplatesShelf v-else-if="view === 'templates'" />
      <!-- The ledger is a full-height column of its own (shelf tabs, then one
           scroller per shelf), so the tab hands it the height and stays out. -->
      <MarketplaceMyListings v-else ref="ledger" class="h-full" />
    </div>
  </div>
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
