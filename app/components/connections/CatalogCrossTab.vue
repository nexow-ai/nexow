<script setup lang="ts">
// The "In other tabs" section of the panel-wide search: venue matches living on
// tabs other than the one being browsed, grouped by the tab that owns them.
// Shared by the catalog tabs and the APIs tab so every tab surfaces the same
// cross-tab results for a query.

import { tabForVenue, type ConnectionsTab, type CrossTabMatches, type CatalogVenue } from '~/connections/connectionCatalog'
import { useVenueConnectionState } from '~/composables/connections/useVenueConnectionState'
import { useConnectionsPanel } from '~/composables/connections/useConnectionsPanel'

withDefaults(defineProps<{
  groups: CrossTabMatches[]
  /** Same grid the hosting list uses, so cross-tab cards line up with in-tab ones. */
  gridCols?: number
  layout?: 'row' | 'tile'
}>(), { gridCols: 1, layout: 'row' })

const { selectedVenueId, connectionsTab } = useConnectionsPanel()
const { connectionCount, connected } = useVenueConnectionState()

/** Same i18n keys the panel's tab strip uses. */
const TAB_LABEL_KEYS: Record<ConnectionsTab, string> = {
  finance: 'connections.tabMarkets',
  ai: 'connections.tabAi',
  wallets: 'connections.tabWallets',
  services: 'connections.tabServices',
  socials: 'connections.tabSocials',
  data: 'connections.tabData',
  apis: 'connections.tabApis'
}

/** A cross-tab card switches the panel to the venue's tab; the detail then opens
 *  there (the panel closes a detail its active tab does not contain). */
function open(venue: CatalogVenue) {
  connectionsTab.value = tabForVenue(venue)
  selectedVenueId.value = venue.id
}
</script>

<template>
  <template v-if="groups.length">
    <div class="flex items-center gap-1.5 pt-1">
      <span class="text-[10px] font-medium uppercase tracking-wide text-dimmed">
        {{ $t('connections.catalog.otherTabs') }}
      </span>
      <div class="h-px flex-1 bg-default" />
    </div>
    <template v-for="crossGroup in groups" :key="crossGroup.tab">
      <div class="flex items-center gap-1.5 px-1">
        <span class="text-[10px] font-medium text-dimmed">{{ $t(TAB_LABEL_KEYS[crossGroup.tab]) }}</span>
        <span class="text-[10px] tabular-nums text-dimmed">{{ crossGroup.venues.length }}</span>
      </div>
      <div
        class="gap-1.5"
        :class="gridCols > 1
          ? ['grid items-stretch', gridCols === 3 ? 'grid-cols-3' : 'grid-cols-2']
          : 'flex flex-col'"
      >
        <ConnectionsVenueCard
          v-for="v in crossGroup.venues"
          :key="v.id"
          :venue="v"
          :layout="layout"
          :connection-count="connectionCount(v.id)"
          :connected="connected(v.id)"
          @select="open(v)"
        />
      </div>
    </template>
  </template>
</template>
