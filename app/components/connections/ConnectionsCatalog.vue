<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import {
  ASSET_CLASSES,
  ASSET_CLASS_ICONS,
  assetClassDescriptionKey,
  CAPABILITY_ICONS,
  CATALOG_FACET_COLORS,
  capabilityDescriptionKey,
  capabilityLabelKey,
  DATA_CAPABILITIES,
  DB_CAPABILITIES,
  FINANCE_CAPABILITIES,
  FINANCE_VENUE_TYPES,
  SOCIAL_CAPABILITIES,
  SOCIAL_VENUE_TYPES,
  SERVICE_CAPABILITIES,
  SERVICE_VENUE_TYPES,
  WALLET_CAPABILITIES,
  INSTRUMENT_TYPES,
  INSTRUMENT_TYPE_ICONS,
  instrumentTypeDescriptionKey,
  venueTypeDescriptionKey,
  venueTypeLabelKey,
  VENUE_TYPE_ICONS,
  filterCatalog,
  validCapabilitiesFor,
  validInstrumentTypesFor,
  validVenueTypesFor,
  type Capability,
  type CatalogVenue,
  type ConnectionsTab
} from '~/connections/connectionCatalog'
import { PROVIDERS } from '~/connections'
import { useConnections } from '~/composables/connections/useConnections'
import { useConnectionsPanel } from '~/composables/connections/useConnectionsPanel'

const props = defineProps<{
  tab: ConnectionsTab
}>()

const { ensureLoaded, connectionsForVenue, isVenueConnected } = useConnections()
const { selectedVenueId } = useConnectionsPanel()

onMounted(ensureLoaded)

const selectedCapabilities = ref<Capability[]>([])
const selectedAssetClasses = ref<string[]>([])
const selectedInstrumentTypes = ref<string[]>([])
const selectedVenueTypes = ref<string[]>([])
/** Saved credentials only (does not include keyless/public venues). */
const connectedOnly = ref(false)
/** Keyless providers that serve data without an API key. */
const publicOnly = ref(false)
/** Hide coming-soon / unwired venues. */
const availableOnly = ref(false)
const searchQuery = ref('')

const quickFilters = computed(() => [
  {
    key: 'connected' as const,
    active: connectedOnly.value,
    icon: 'i-lucide-plug',
    labelKey: 'connections.catalog.connectedOnly'
  },
  {
    key: 'public' as const,
    active: publicOnly.value,
    icon: 'i-lucide-globe',
    labelKey: 'connections.catalog.publicData'
  },
  {
    key: 'available' as const,
    active: availableOnly.value,
    icon: 'i-lucide-circle-check',
    labelKey: 'connections.catalog.availableOnly'
  }
])

type FilterGroupKey = 'venueType' | 'capability' | 'assetClass' | 'instrumentType'

const filterGroupsOpen = ref<Record<FilterGroupKey, boolean>>({
  venueType: false,
  capability: false,
  assetClass: false,
  instrumentType: false
})

const showMarketFacets = computed(() => {
  if (props.tab !== 'finance') return false
  const caps = selectedCapabilities.value
  if (!caps.length) return true
  return caps.some((c) => !DB_CAPABILITIES.has(c))
})

const tabCapabilities = computed(() =>
  props.tab === 'finance' ? FINANCE_CAPABILITIES
  : props.tab === 'socials' ? SOCIAL_CAPABILITIES
  : props.tab === 'services' ? SERVICE_CAPABILITIES
  : props.tab === 'wallets' ? WALLET_CAPABILITIES
  : DATA_CAPABILITIES
)

// Finance, Socials, and Services browse by provider type; the Data tab does not.
const tabVenueTypes = computed(() =>
  props.tab === 'socials' ? SOCIAL_VENUE_TYPES
  : props.tab === 'finance' ? FINANCE_VENUE_TYPES
  : props.tab === 'services' ? SERVICE_VENUE_TYPES
  : []
)

const showVenueTypeFacet = computed(
  () => props.tab === 'finance' || props.tab === 'socials' || props.tab === 'services'
)

const validInstruments = computed(() => validInstrumentTypesFor(selectedAssetClasses.value))
const normalizedSearch = computed(() => searchQuery.value.trim().toLocaleLowerCase())

const marketAssetClasses = computed(() =>
  showMarketFacets.value ? selectedAssetClasses.value : []
)
const marketInstrumentTypes = computed(() =>
  showMarketFacets.value ? selectedInstrumentTypes.value : []
)

function isPublicVenue(venueId: string): boolean {
  return PROVIDERS[venueId]?.requiresKey === false
}

function hasSavedConnection(venueId: string): boolean {
  return connectionsForVenue(venueId).length > 0
}

/** Quick chips: Available ANDs; Connected/Public OR when both are on. */
function matchesQuickFilters(venue: CatalogVenue): boolean {
  if (availableOnly.value && !venue.available) return false
  const wantConnected = connectedOnly.value
  const wantPublic = publicOnly.value
  if (!wantConnected && !wantPublic) return true
  const okConnected = wantConnected && hasSavedConnection(venue.id)
  const okPublic = wantPublic && isPublicVenue(venue.id)
  return okConnected || okPublic
}

function hasQuickFilters(): boolean {
  return connectedOnly.value || publicOnly.value || availableOnly.value
}

function narrowByQuickFilters<T extends string>(ids: Set<T>, matches: (id: T) => boolean): Set<T> {
  if (!hasQuickFilters()) return ids
  const narrowed = new Set<T>()
  for (const id of ids) {
    if (matches(id)) narrowed.add(id)
  }
  return narrowed
}

const validVenueTypes = computed(() =>
  narrowByQuickFilters(
    validVenueTypesFor(
      marketAssetClasses.value,
      marketInstrumentTypes.value,
      selectedCapabilities.value,
      props.tab
    ),
    (vt) =>
      filterCatalog({
        assetClasses: marketAssetClasses.value,
        instrumentTypes: marketInstrumentTypes.value,
        capabilities: selectedCapabilities.value,
        venueTypes: [vt],
        tab: props.tab
      }).some((v) => matchesQuickFilters(v))
  )
)

const validCapabilities = computed(() =>
  narrowByQuickFilters(
    validCapabilitiesFor(
      marketAssetClasses.value,
      marketInstrumentTypes.value,
      selectedVenueTypes.value,
      props.tab
    ),
    (cap) =>
      filterCatalog({
        assetClasses: marketAssetClasses.value,
        instrumentTypes: marketInstrumentTypes.value,
        venueTypes: selectedVenueTypes.value,
        capabilities: [cap],
        tab: props.tab
      }).some((v) => matchesQuickFilters(v))
  )
)

function toggle<T extends string>(list: { value: T[] }, id: T) {
  const i = list.value.indexOf(id)
  if (i >= 0) list.value = list.value.filter((x) => x !== id)
  else list.value = [...list.value, id]
}

function pruneSelections() {
  selectedInstrumentTypes.value = selectedInstrumentTypes.value.filter((t) => validInstruments.value.has(t))
  selectedVenueTypes.value = selectedVenueTypes.value.filter((t) => validVenueTypes.value.has(t))
  selectedCapabilities.value = selectedCapabilities.value.filter((c) => validCapabilities.value.has(c))
}

function filterBySearch(list: CatalogVenue[]): CatalogVenue[] {
  const query = normalizedSearch.value
  if (!query) return list
  return list.filter((v) =>
    v.name.toLocaleLowerCase().includes(query) || v.id.toLocaleLowerCase().includes(query)
  )
}

function toggleCapability(id: Capability) {
  if (!validCapabilities.value.has(id)) return
  toggle(selectedCapabilities, id)
}

function toggleAssetClass(id: string) {
  toggle(selectedAssetClasses, id)
  pruneSelections()
}

function toggleInstrumentType(id: string) {
  if (!validInstruments.value.has(id)) return
  toggle(selectedInstrumentTypes, id)
  pruneSelections()
}

function toggleVenueType(id: string) {
  if (!validVenueTypes.value.has(id)) return
  toggle(selectedVenueTypes, id)
  selectedCapabilities.value = selectedCapabilities.value.filter((c) => validCapabilities.value.has(c))
}

function clearFilters() {
  connectedOnly.value = false
  publicOnly.value = false
  availableOnly.value = false
  searchQuery.value = ''
  selectedCapabilities.value = []
  selectedAssetClasses.value = []
  selectedInstrumentTypes.value = []
  selectedVenueTypes.value = []
}

function toggleQuickFilter(key: 'connected' | 'public' | 'available') {
  if (key === 'connected') connectedOnly.value = !connectedOnly.value
  else if (key === 'public') publicOnly.value = !publicOnly.value
  else availableOnly.value = !availableOnly.value
  pruneSelections()
}

function countMatchingVenues(opts: Parameters<typeof filterCatalog>[0]) {
  return filterBySearch(filterCatalog(opts)).filter((v) => matchesQuickFilters(v)).length
}

const baseFilterOpts = computed(() => ({
  assetClasses: marketAssetClasses.value,
  instrumentTypes: marketInstrumentTypes.value,
  venueTypes: selectedVenueTypes.value,
  capabilities: selectedCapabilities.value,
  tab: props.tab
}))

const assetClassCounts = computed(() => {
  const counts: Record<string, number> = {}
  const base = baseFilterOpts.value
  for (const ac of ASSET_CLASSES) {
    const acs = selectedAssetClasses.value.includes(ac.id)
      ? selectedAssetClasses.value
      : [...selectedAssetClasses.value, ac.id]
    counts[ac.id] = countMatchingVenues({ ...base, assetClasses: acs })
  }
  return counts
})

const instrumentTypeCounts = computed(() => {
  const counts: Record<string, number> = {}
  const base = baseFilterOpts.value
  for (const it of INSTRUMENT_TYPES) {
    const its = selectedInstrumentTypes.value.includes(it.id)
      ? selectedInstrumentTypes.value
      : [...selectedInstrumentTypes.value, it.id]
    counts[it.id] = countMatchingVenues({ ...base, instrumentTypes: its })
  }
  return counts
})

const venueTypeCounts = computed(() => {
  const counts: Record<string, number> = {}
  const base = baseFilterOpts.value
  for (const vt of tabVenueTypes.value) {
    counts[vt.id] = countMatchingVenues({ ...base, venueTypes: [vt.id] })
  }
  return counts
})

const capabilityCounts = computed(() => {
  const counts: Record<string, number> = {}
  const base = baseFilterOpts.value
  for (const cap of tabCapabilities.value) {
    counts[cap] = countMatchingVenues({ ...base, capabilities: [cap] })
  }
  return counts
})

const selectedFacetCount = computed(
  () =>
    selectedCapabilities.value.length +
    selectedAssetClasses.value.length +
    selectedInstrumentTypes.value.length +
    selectedVenueTypes.value.length
)

const hasFilters = computed(
  () => hasQuickFilters() || normalizedSearch.value.length > 0 || selectedFacetCount.value > 0
)

const venues = computed(() =>
  filterBySearch(filterCatalog(baseFilterOpts.value)).filter((v) => matchesQuickFilters(v))
)

function quickChipClass(active: boolean) {
  return [
    'inline-flex h-6 shrink-0 items-center gap-1 rounded-full border px-2 text-[10px] font-medium leading-none transition',
    active
      ? 'border-primary/35 bg-primary/10 text-primary'
      : 'border-default/70 bg-default/50 text-muted hover:bg-elevated hover:text-toned'
  ]
}

function clearSearch() {
  searchQuery.value = ''
}

function setFilterGroupOpen(group: FilterGroupKey, event: Event) {
  filterGroupsOpen.value = {
    ...filterGroupsOpen.value,
    [group]: (event.currentTarget as HTMLDetailsElement).open
  }
}

function filterChipClass(active: boolean) {
  return [
    'inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] leading-4 transition disabled:cursor-not-allowed disabled:opacity-30',
    active
      ? 'border-primary/30 bg-primary/10 text-primary'
      : 'border-transparent bg-elevated/30 text-toned hover:border-default hover:bg-elevated'
  ]
}
</script>

<template>
  <div class="flex flex-col gap-2">
    <div class="flex flex-col gap-1 rounded-lg border border-default bg-elevated/25 p-1">
      <div class="flex items-center gap-1">
        <div class="flex min-w-0 flex-1 flex-wrap items-center gap-1">
          <button
            v-for="chip in quickFilters"
            :key="chip.key"
            type="button"
            :class="quickChipClass(chip.active)"
            :aria-pressed="chip.active"
            @click="toggleQuickFilter(chip.key)"
          >
            <UIcon :name="chip.icon" class="size-2.5 shrink-0" />
            {{ $t(chip.labelKey) }}
          </button>
        </div>
        <div class="flex shrink-0 items-center gap-1.5 pe-0.5">
          <span class="text-[10px] tabular-nums text-dimmed">{{ venues.length }}</span>
          <button
            v-if="hasFilters"
            type="button"
            class="text-[10px] text-primary hover:underline"
            @click="clearFilters"
          >
            {{ $t('connections.catalog.clearFilters') }}
          </button>
        </div>
      </div>

      <UInput
        v-model="searchQuery"
        icon="i-lucide-search"
        size="xs"
        class="w-full"
        :placeholder="$t('connections.catalog.search')"
        :ui="{ trailing: 'pe-1' }"
      >
        <template v-if="searchQuery" #trailing>
          <UButton
            icon="i-lucide-x"
            color="neutral"
            variant="ghost"
            size="3xs"
            square
            :aria-label="$t('connections.catalog.clearSearch')"
            @click="clearSearch"
          />
        </template>
      </UInput>
    </div>

    <div class="flex flex-col gap-1">
      <details
        v-if="showVenueTypeFacet"
        class="catalog-filter-group"
        :open="filterGroupsOpen.venueType"
        @toggle="setFilterGroupOpen('venueType', $event)"
      >
        <summary class="catalog-filter-summary">
          <span class="flex min-w-0 items-center gap-1.5">
            <span class="size-1.5 shrink-0 rounded-full" :class="CATALOG_FACET_COLORS.venue_type.dot" />
            <span class="truncate">{{ $t('connections.catalog.venueType') }}</span>
          </span>
          <span class="flex items-center gap-1.5">
            <span
              v-if="selectedVenueTypes.length"
              class="rounded bg-primary/10 px-1 text-[10px] text-primary"
            >{{ selectedVenueTypes.length }}</span>
            <UIcon name="i-lucide-chevron-down" class="catalog-filter-chevron size-3 text-dimmed" />
          </span>
        </summary>
        <div class="flex flex-wrap gap-1 px-1 pb-1 pt-0.5">
          <ConnectionsCatalogFacetHint
            v-for="vt in tabVenueTypes"
            :key="vt.id"
            :label="$t(venueTypeLabelKey(vt.id))"
            :description="$t(venueTypeDescriptionKey(vt.id))"
            :icon="VENUE_TYPE_ICONS[vt.id]"
            :count="venueTypeCounts[vt.id]"
          >
            <span
              class="inline-flex"
              :class="!validVenueTypes.has(vt.id) ? 'cursor-not-allowed' : undefined"
            >
              <button
                type="button"
                :disabled="!validVenueTypes.has(vt.id)"
                :class="filterChipClass(selectedVenueTypes.includes(vt.id))"
                @click="toggleVenueType(vt.id)"
              >
                <UIcon
                  v-if="VENUE_TYPE_ICONS[vt.id]"
                  :name="VENUE_TYPE_ICONS[vt.id]"
                  class="size-3 shrink-0"
                />
                {{ $t(venueTypeLabelKey(vt.id)) }}
              </button>
            </span>
          </ConnectionsCatalogFacetHint>
        </div>
      </details>

      <details
        class="catalog-filter-group"
        :open="filterGroupsOpen.capability"
        @toggle="setFilterGroupOpen('capability', $event)"
      >
        <summary class="catalog-filter-summary">
          <span class="flex min-w-0 items-center gap-1.5">
            <span class="size-1.5 shrink-0 rounded-full" :class="CATALOG_FACET_COLORS.capability.dot" />
            <span class="truncate">{{ $t('connections.catalog.capability') }}</span>
          </span>
          <span class="flex items-center gap-1.5">
            <span
              v-if="selectedCapabilities.length"
              class="rounded bg-primary/10 px-1 text-[10px] text-primary"
            >{{ selectedCapabilities.length }}</span>
            <UIcon name="i-lucide-chevron-down" class="catalog-filter-chevron size-3 text-dimmed" />
          </span>
        </summary>
        <div class="flex flex-wrap gap-1 px-1 pb-1 pt-0.5">
          <ConnectionsCatalogFacetHint
            v-for="cap in tabCapabilities"
            :key="cap"
            :label="$t(capabilityLabelKey(cap))"
            :description="$t(capabilityDescriptionKey(cap))"
            :icon="CAPABILITY_ICONS[cap]"
            :count="capabilityCounts[cap]"
          >
            <span
              class="inline-flex"
              :class="!validCapabilities.has(cap) ? 'cursor-not-allowed' : undefined"
            >
              <button
                type="button"
                :disabled="!validCapabilities.has(cap)"
                :class="filterChipClass(selectedCapabilities.includes(cap))"
                @click="toggleCapability(cap)"
              >
                <UIcon
                  v-if="CAPABILITY_ICONS[cap]"
                  :name="CAPABILITY_ICONS[cap]"
                  class="size-3 shrink-0"
                />
                {{ $t(capabilityLabelKey(cap)) }}
              </button>
            </span>
          </ConnectionsCatalogFacetHint>
        </div>
      </details>

      <details
        v-if="showMarketFacets"
        class="catalog-filter-group"
        :open="filterGroupsOpen.assetClass"
        @toggle="setFilterGroupOpen('assetClass', $event)"
      >
        <summary class="catalog-filter-summary">
          <span class="flex min-w-0 items-center gap-1.5">
            <span class="size-1.5 shrink-0 rounded-full" :class="CATALOG_FACET_COLORS.asset_class.dot" />
            <span class="truncate">{{ $t('connections.catalog.assetClass') }}</span>
          </span>
          <span class="flex items-center gap-1.5">
            <span
              v-if="selectedAssetClasses.length"
              class="rounded bg-primary/10 px-1 text-[10px] text-primary"
            >{{ selectedAssetClasses.length }}</span>
            <UIcon name="i-lucide-chevron-down" class="catalog-filter-chevron size-3 text-dimmed" />
          </span>
        </summary>
        <div class="flex flex-wrap gap-1 px-1 pb-1 pt-0.5">
          <ConnectionsCatalogFacetHint
            v-for="ac in ASSET_CLASSES"
            :key="ac.id"
            :label="ac.name"
            :description="$t(assetClassDescriptionKey(ac.id))"
            :icon="ASSET_CLASS_ICONS[ac.id]"
            :count="assetClassCounts[ac.id]"
          >
            <button
              type="button"
              :class="filterChipClass(selectedAssetClasses.includes(ac.id))"
              @click="toggleAssetClass(ac.id)"
            >
              <UIcon
                v-if="ASSET_CLASS_ICONS[ac.id]"
                :name="ASSET_CLASS_ICONS[ac.id]"
                class="size-3 shrink-0"
              />
              {{ ac.name }}
            </button>
          </ConnectionsCatalogFacetHint>
        </div>
      </details>

      <details
        v-if="showMarketFacets"
        class="catalog-filter-group"
        :open="filterGroupsOpen.instrumentType"
        @toggle="setFilterGroupOpen('instrumentType', $event)"
      >
        <summary class="catalog-filter-summary">
          <span class="flex min-w-0 items-center gap-1.5">
            <span class="size-1.5 shrink-0 rounded-full" :class="CATALOG_FACET_COLORS.instrument_type.dot" />
            <span class="truncate">{{ $t('connections.catalog.instrumentType') }}</span>
          </span>
          <span class="flex items-center gap-1.5">
            <span
              v-if="selectedInstrumentTypes.length"
              class="rounded bg-primary/10 px-1 text-[10px] text-primary"
            >{{ selectedInstrumentTypes.length }}</span>
            <UIcon name="i-lucide-chevron-down" class="catalog-filter-chevron size-3 text-dimmed" />
          </span>
        </summary>
        <div class="flex flex-wrap gap-1 px-1 pb-1 pt-0.5">
          <ConnectionsCatalogFacetHint
            v-for="it in INSTRUMENT_TYPES"
            :key="it.id"
            :label="it.label"
            :description="$t(instrumentTypeDescriptionKey(it.id))"
            :icon="INSTRUMENT_TYPE_ICONS[it.id]"
            :count="instrumentTypeCounts[it.id]"
          >
            <span
              class="inline-flex"
              :class="!validInstruments.has(it.id) ? 'cursor-not-allowed' : undefined"
            >
              <button
                type="button"
                :disabled="!validInstruments.has(it.id)"
                :class="filterChipClass(selectedInstrumentTypes.includes(it.id))"
                @click="toggleInstrumentType(it.id)"
              >
                <UIcon
                  v-if="INSTRUMENT_TYPE_ICONS[it.id]"
                  :name="INSTRUMENT_TYPE_ICONS[it.id]"
                  class="size-3 shrink-0"
                />
                {{ it.label }}
              </button>
            </span>
          </ConnectionsCatalogFacetHint>
        </div>
      </details>
    </div>

    <div class="h-px bg-default" />

    <TransitionGroup
      v-if="venues.length"
      name="venue-list"
      tag="div"
      class="relative flex flex-col gap-1.5"
    >
      <ConnectionsVenueCard
        v-for="v in venues"
        :key="v.id"
        :venue="v"
        :connection-count="connectionsForVenue(v.id).length"
        :connected="isVenueConnected(v.id)"
        @select="selectedVenueId = v.id"
      />
    </TransitionGroup>
    <Transition name="venue-empty">
      <p v-if="!venues.length" class="px-1 py-6 text-center text-xs text-dimmed">
        {{ $t('connections.catalog.noResults') }}
      </p>
    </Transition>
  </div>
</template>

<style scoped>
.catalog-filter-group {
  border: 1px solid transparent;
  border-radius: 0.375rem;
  background-color: color-mix(in oklch, var(--ui-bg-elevated, var(--ui-bg)) 24%, transparent);
}

.catalog-filter-group[open] {
  border-color: color-mix(in oklch, var(--ui-border) 76%, transparent);
  background-color: color-mix(in oklch, var(--ui-bg-elevated, var(--ui-bg)) 40%, transparent);
}

.catalog-filter-summary {
  display: flex;
  min-height: 1.75rem;
  cursor: pointer;
  list-style: none;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0.25rem 0.375rem;
  font-size: 0.6875rem;
  font-weight: 500;
  color: var(--ui-text-muted);
}

.catalog-filter-summary::-webkit-details-marker {
  display: none;
}

.catalog-filter-summary:hover {
  color: var(--ui-text);
}

.catalog-filter-chevron {
  transition: transform 0.16s ease;
}

.catalog-filter-group[open] .catalog-filter-chevron {
  transform: rotate(180deg);
}

.venue-list-move,
.venue-list-enter-active,
.venue-list-leave-active {
  transition:
    opacity 0.18s ease,
    transform 0.22s ease;
}

.venue-list-enter-from {
  opacity: 0;
  transform: translateY(8px) scale(0.98);
}

.venue-list-leave-to {
  opacity: 0;
  transform: translateX(10px) scale(0.98);
}

.venue-list-leave-active {
  position: absolute;
  width: 100%;
}

.venue-empty-enter-active,
.venue-empty-leave-active {
  transition:
    opacity 0.16s ease,
    transform 0.16s ease;
}

.venue-empty-enter-from,
.venue-empty-leave-to {
  opacity: 0;
  transform: translateY(4px);
}

@media (prefers-reduced-motion: reduce) {
  .venue-list-move,
  .venue-list-enter-active,
  .venue-list-leave-active,
  .venue-empty-enter-active,
  .venue-empty-leave-active {
    transition: opacity 0.01s linear;
  }

  .venue-list-enter-from,
  .venue-list-leave-to,
  .venue-empty-enter-from,
  .venue-empty-leave-to {
    transform: none;
  }
}
</style>
