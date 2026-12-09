<script setup lang="ts">
import { computed, watch } from 'vue'
import { getVenue } from '~/connections/connectionCatalog'

const { connectionsOpen, selectedVenueId, connectionsTab, connectionsSearch } = useConnectionsPanel()
const { widthFor, overlayActive, panelResizable, isResizing } = usePanelBehavior()
const { isPanelExpanded } = usePanelExpand()
// A page of the app shell (/connectors) instead of a side panel — see usePanelPage.
const { page: pagePanel, columnClass: pageColumnClass } = usePanelPage()
// Two columns once the column is wide enough — page, maximized or dragged wide (usePanelWide).
const { el: panelColumn, wide: panelWide } = usePanelWide()
// Maximized: this panel's column is lifted into a fullscreen sheet over the app
// (see `.chrome-panel-expanded`). Same DOM, repositioned — never a remount.
const expanded = computed(() => !pagePanel && connectionsOpen.value && isPanelExpanded('connectors'))
const panelInfo = usePanelInfoMenu('connectors')
const { t } = useI18n({ useScope: 'global' })

const tabItems = computed(() => [
  { value: 'finance', label: t('connections.tabMarkets'), icon: 'i-lucide-landmark' },
  { value: 'ai', label: t('connections.tabAi'), icon: 'i-lucide-sparkles' },
  { value: 'wallets', label: t('connections.tabWallets'), icon: 'i-lucide-wallet' },
  { value: 'services', label: t('connections.tabServices'), icon: 'i-lucide-globe-2' },
  { value: 'socials', label: t('connections.tabSocials'), icon: 'i-lucide-share-2' },
  { value: 'data', label: t('connections.tabData'), icon: 'i-lucide-database' },
  { value: 'apis', label: t('connections.tabApis'), icon: 'i-lucide-braces' }
])

// Master-detail within the panel: a selected venue swaps the catalog list for
// its detail (docs + accounts). Resolves to null if the id is unknown.
const selectedVenue = computed(() => (selectedVenueId.value ? getVenue(selectedVenueId.value) ?? null : null))

// Typing while a detail is open means the user wants the list back — the detail
// would otherwise cover the results the query just changed.
watch(connectionsSearch, (q) => {
  if (q && selectedVenueId.value) selectedVenueId.value = null
})
</script>

<template>
  <aside
    class="relative h-full shrink-0 overflow-hidden"
    :class="pagePanel ? 'w-full bg-transparent' : [
      !expanded && overlayActive ? 'bg-default/80 backdrop-blur' : 'bg-default',
      connectionsOpen ? 'border-l border-default' : '',
      'transition-[background-color,backdrop-filter] duration-200 ease-out',
      isResizing ? '' : 'transition-[width] duration-200 ease-out'
    ]"
    :style="pagePanel ? undefined : { width: connectionsOpen ? widthFor('connectors') + 'px' : '0px' }"
    @contextmenu.prevent="panelInfo.onContextMenu"
  >
    <UiPanelResizeHandle v-if="panelResizable && !expanded && !pagePanel" :panel-id="'connectors'" />
    <UiPanelInfoMenu :panel-id="'connectors'" />
    <div
      class="flex flex-col"
      ref="panelColumn"
      :class="[expanded ? 'chrome-panel-expanded' : ['h-full', pageColumnClass], { 'panel-wide': panelWide, 'panel-wide--nav': panelWide && !pagePanel }]"
      :style="expanded || pagePanel ? undefined : { width: widthFor('connectors') + 'px' }"
    >
      <header class="chrome-panel-header">
        <UiPanelTitle icon="i-lucide-plug" :title="$t('connections.title')" panel-id="connectors" />
        <div class="flex items-center gap-1">
          <UiPanelExpandButton :panel-id="'connectors'" />
          <UButton
            v-if="!pagePanel"
            icon="i-lucide-x"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="$t('connections.close')"
            @click="connectionsOpen = false"
          />
        </div>
      </header>

      <!-- Connected venues across every tab, as logo squares — the same disclosure
           the Account panel keeps its on-device accounts under. Hidden while empty. -->
      <ConnectionsConnectedShelf v-if="!(panelWide && !pagePanel)" class="panel-page-aside" />

      <div :class="pagePanel ? 'px-[var(--page-inset)] pb-1 pt-3' : 'px-2 pb-1 pt-2'">
        <UInput
          v-model="connectionsSearch"
          icon="i-lucide-search"
          :size="pagePanel ? 'md' : 'xs'"
          class="w-full"
          :class="pagePanel ? 'max-w-xl' : ''"
          :placeholder="connectionsTab === 'apis' ? $t('connections.apis.search') : $t('connections.catalog.search')"
          :ui="{ trailing: 'pe-1' }"
        >
          <template v-if="connectionsSearch" #trailing>
            <UButton
              icon="i-lucide-x"
              color="neutral"
              variant="ghost"
              size="3xs"
              square
              :aria-label="$t('connections.catalog.clearSearch')"
              @click="connectionsSearch = ''"
            />
          </template>
        </UInput>
      </div>

      <!-- Not flush: the search box sits between these tabs and the title bar, so
           the row keeps a rule of its own rather than hanging off the chrome's. -->
      <UiPanelTabs v-model="connectionsTab" :items="tabItems" :vertical="panelWide && !pagePanel" :flush="false">
        <!-- Wide, the tabs are a list down the left and the shelf leads it. -->
        <template v-if="panelWide && !pagePanel" #leading>
          <ConnectionsConnectedShelf class="-mx-3 -mt-3 mb-2 border-b border-default" />
        </template>
      </UiPanelTabs>

      <div class="panel-page-main relative min-h-0 flex-1 overflow-hidden">
        <div
          class="h-full overflow-hidden"
          :class="selectedVenue ? 'pointer-events-none' : undefined"
        >
          <Transition name="connections-tab" mode="out-in">
            <div :key="connectionsTab" class="panel-page-body h-full overflow-y-auto p-2">
              <ConnectionsCatalog v-if="connectionsTab === 'finance'" tab="finance" />
              <ConnectionsCatalog v-else-if="connectionsTab === 'wallets'" tab="wallets" />
              <ConnectionsCatalog v-else-if="connectionsTab === 'data'" tab="data" />
              <ConnectionsCatalog v-else-if="connectionsTab === 'services'" tab="services" />
              <ConnectionsCatalog v-else-if="connectionsTab === 'ai'" tab="ai" />
              <ConnectionsApiDirectory v-else-if="connectionsTab === 'apis'" />
              <ConnectionsCatalog v-else tab="socials" />
            </div>
          </Transition>
        </div>

        <Transition name="venue-detail-slide">
          <div
            v-if="selectedVenue"
            :key="selectedVenue.id"
            class="absolute inset-0 overflow-y-auto bg-default p-2"
          >
            <ConnectionsVenueDetail
              :venue="selectedVenue"
              @back="selectedVenueId = null"
            />
          </div>
        </Transition>
      </div>
    </div>
  </aside>
</template>

<style scoped>
.connections-tab-enter-active,
.connections-tab-leave-active {
  transition:
    opacity 0.16s ease,
    transform 0.18s cubic-bezier(0.22, 1, 0.36, 1);
}

.connections-tab-enter-from {
  opacity: 0;
  transform: translateX(-12px);
}

.connections-tab-leave-to {
  opacity: 0;
  transform: translateX(12px);
}

.venue-detail-slide-enter-active,
.venue-detail-slide-leave-active {
  transition:
    opacity 0.16s ease,
    transform 0.18s cubic-bezier(0.22, 1, 0.36, 1);
}

.venue-detail-slide-enter-from,
.venue-detail-slide-leave-to {
  opacity: 0;
  transform: translateX(28px);
}

@media (prefers-reduced-motion: reduce) {
  .connections-tab-enter-active,
  .connections-tab-leave-active,
  .venue-detail-slide-enter-active,
  .venue-detail-slide-leave-active {
    transition: opacity 0.01s linear;
  }

  .connections-tab-enter-from,
  .connections-tab-leave-to,
  .venue-detail-slide-enter-from,
  .venue-detail-slide-leave-to {
    transform: none;
  }
}
</style>
