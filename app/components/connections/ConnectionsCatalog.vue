<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { whenIdle } from '~/utils/idle'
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
  AI_CAPABILITIES,
  AI_VENUE_TYPES,
  WALLET_CAPABILITIES,
  INSTRUMENT_TYPES,
  INSTRUMENT_TYPE_ICONS,
  instrumentTypeDescriptionKey,
  venueTypeDescriptionKey,
  venueTypeLabelKey,
  VENUE_TYPE_ICONS,
  CONNECTIVITY_ICONS,
  connectivityDescriptionKey,
  connectivityLabelKey,
  REGION_ICONS,
  regionDescriptionKey,
  regionLabelKey,
  CHAIN_ICONS,
  chainDescriptionKey,
  chainLabelKey,
  WALLET_TYPE_ICONS,
  walletTypeDescriptionKey,
  walletTypeLabelKey,
  tabSecondaryFacets,
  tabWalletFacets,
  searchOtherTabs,
  filterCatalog,
  validCapabilitiesFor,
  validChainsFor,
  validConnectivityFor,
  validInstrumentTypesFor,
  validRegionsFor,
  validVenueTypesFor,
  validWalletTypesFor,
  type Capability,
  type CatalogFilter,
  type CatalogVenue,
  type ConnectionsTab
} from '~/connections/connectionCatalog'
import { PROVIDERS } from '~/connections'
import { useConnections } from '~/composables/connections/useConnections'
import { useVenueConnectionState } from '~/composables/connections/useVenueConnectionState'
import { useConnectionsPanel } from '~/composables/connections/useConnectionsPanel'
import { usePanelBehavior } from '~/composables/ui-chrome/usePanelBehavior'

const props = defineProps<{
  tab: ConnectionsTab
}>()

const { ensureLoaded } = useConnections()
const { connectionCount, connected } = useVenueConnectionState()
const { selectedVenueId, connectionsSearch } = useConnectionsPanel()
const { widthFor } = usePanelBehavior()

onMounted(ensureLoaded)

// The list's cards are display:none while the panel is closed (see the template); the
// open flag flips synchronously with the open, so the first frame of the open has them.
const { isPanelOpen } = usePanelBehavior()
// As the /connectors page (usePanelPage) the catalogue is always on screen, and its
// width is the page's, not the side panel's.
const panelPage = usePanelPage()
const panelOpen = computed(() => panelPage.page || isPanelOpen('connectors'))
const root = ref<HTMLElement | null>(null)
const rootWidth = ref(0)
if (import.meta.client && panelPage.page) {
  let observer: ResizeObserver | null = null
  onMounted(() => {
    if (!root.value) return
    observer = new ResizeObserver(([entry]) => { rootWidth.value = entry?.contentRect.width ?? 0 })
    observer.observe(root.value)
  })
  onBeforeUnmount(() => observer?.disconnect())
}


// Multi-column card grid once the connectors panel is wide enough to breathe.
// Thresholds leave ~240px per card after padding/filters chrome.
const panelWidth = computed(() => (panelPage.page ? rootWidth.value : widthFor('connectors')))
const venueGridCols = computed(() => {
  if (panelPage.page && panelWidth.value >= 1080) return 4
  if (panelWidth.value >= 820) return 3
  if (panelWidth.value >= 540) return 2
  return 1
})
const venueCardLayout = computed(() => (venueGridCols.value > 1 ? 'tile' : 'row'))

const selectedCapabilities = ref<Capability[]>([])
const selectedAssetClasses = ref<string[]>([])
const selectedInstrumentTypes = ref<string[]>([])
const selectedVenueTypes = ref<string[]>([])
/** Secondary facets — transport and market. Cross-cutting, so unlike the market
 *  facets they are offered on every tab that has more than one value to pick. */
const selectedConnectivity = ref<string[]>([])
const selectedRegions = ref<string[]>([])
/** Wallet facets — the chains a wallet reaches and how it is reached. Every other
 *  facet is identical across all five wallets, so these are the Wallets tab's
 *  only real filters. */
const selectedChains = ref<string[]>([])
const selectedWalletTypes = ref<string[]>([])
/** Saved credentials only (does not include keyless/public venues). */
const connectedOnly = ref(false)
/** Keyless providers that serve data without an API key. */
const publicOnly = ref(false)
/** Hide coming-soon / unwired venues. */
const availableOnly = ref(false)
/** Fast Connectors: one-step OAuth / QR connections (no API keys). */
const fastOnly = ref(false)
/** The facet groups are a lot of chrome for a first open — collapsed behind one
 *  "Filters" row until asked for. */
const filtersOpen = ref(false)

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
  },
  {
    key: 'fast' as const,
    active: fastOnly.value,
    icon: 'i-lucide-zap',
    labelKey: 'connections.catalog.fastOnly'
  }
])

type FilterGroupKey =
  | 'venueType'
  | 'capability'
  | 'assetClass'
  | 'instrumentType'
  | 'connectivity'
  | 'region'
  | 'chain'
  | 'walletType'

const filterGroupsOpen = ref<Record<FilterGroupKey, boolean>>({
  venueType: true,
  capability: true,
  assetClass: true,
  instrumentType: true,
  connectivity: true,
  region: true,
  chain: true,
  walletType: true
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
  : props.tab === 'ai' ? AI_CAPABILITIES
  : props.tab === 'wallets' ? WALLET_CAPABILITIES
  : DATA_CAPABILITIES
)

// Finance, AI, Socials, and Services browse by provider type; the Data tab does not.
const tabVenueTypes = computed(() =>
  props.tab === 'socials' ? SOCIAL_VENUE_TYPES
  : props.tab === 'finance' ? FINANCE_VENUE_TYPES
  : props.tab === 'services' ? SERVICE_VENUE_TYPES
  : props.tab === 'ai' ? AI_VENUE_TYPES
  : []
)

const showVenueTypeFacet = computed(
  () => props.tab === 'finance' || props.tab === 'socials' || props.tab === 'services' || props.tab === 'ai'
)

// Same rule the secondary facets follow: a group offering a single chip every
// venue carries is a dead control. On Wallets that is the capability group —
// `wallet_tracking` is the only value and all five wallets have it.
const showCapabilityFacet = computed(() => tabCapabilities.value.length > 1)

const walletFacets = computed(() => tabWalletFacets(props.tab))
const tabChains = computed(() => walletFacets.value.chains)
const tabWalletTypes = computed(() => walletFacets.value.walletTypes)

// Only offer a secondary facet where it can actually split the tab — every
// database is `global`, so a lone Global chip there would filter nothing.
const secondaryFacets = computed(() => tabSecondaryFacets(props.tab))
const tabConnectivity = computed(() => secondaryFacets.value.connectivity)
const tabRegions = computed(() => secondaryFacets.value.regions)

const validInstruments = computed(() => validInstrumentTypesFor(selectedAssetClasses.value))
const normalizedSearch = computed(() => connectionsSearch.value.trim().toLocaleLowerCase())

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
  return connectionCount(venueId) > 0
}

/** Quick chips: Available ANDs; Connected/Public OR when both are on. */
function matchesQuickFilters(venue: CatalogVenue): boolean {
  if (availableOnly.value && !venue.available) return false
  if (fastOnly.value && !venue.fast) return false
  const wantConnected = connectedOnly.value
  const wantPublic = publicOnly.value
  if (!wantConnected && !wantPublic) return true
  const okConnected = wantConnected && hasSavedConnection(venue.id)
  const okPublic = wantPublic && isPublicVenue(venue.id)
  return okConnected || okPublic
}

function hasQuickFilters(): boolean {
  return connectedOnly.value || publicOnly.value || availableOnly.value || fastOnly.value
}

function narrowByQuickFilters<T extends string>(ids: Set<T>, matches: (id: T) => boolean): Set<T> {
  if (!hasQuickFilters()) return ids
  const narrowed = new Set<T>()
  for (const id of ids) {
    if (matches(id)) narrowed.add(id)
  }
  return narrowed
}

/** The secondary selections, passed to every validity probe so choosing a
 *  transport or a region also greys out the primary chips it rules out. */
const secondarySelection = computed(() => ({
  connectivity: selectedConnectivity.value,
  regions: selectedRegions.value,
  chains: selectedChains.value,
  walletTypes: selectedWalletTypes.value
}))

const validVenueTypes = computed(() =>
  narrowByQuickFilters(
    validVenueTypesFor(
      marketAssetClasses.value,
      marketInstrumentTypes.value,
      selectedCapabilities.value,
      props.tab,
      secondarySelection.value
    ),
    (vt) =>
      filterCatalog({
        ...secondarySelection.value,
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
      props.tab,
      secondarySelection.value
    ),
    (cap) =>
      filterCatalog({
        ...secondarySelection.value,
        assetClasses: marketAssetClasses.value,
        instrumentTypes: marketInstrumentTypes.value,
        venueTypes: selectedVenueTypes.value,
        capabilities: [cap],
        tab: props.tab
      }).some((v) => matchesQuickFilters(v))
  )
)

/** The whole current selection, as one catalog filter. */
const fullSelection = computed<CatalogFilter>(() => ({
  ...secondarySelection.value,
  assetClasses: marketAssetClasses.value,
  instrumentTypes: marketInstrumentTypes.value,
  venueTypes: selectedVenueTypes.value,
  capabilities: selectedCapabilities.value,
  tab: props.tab
}))

/** Which options of one cross-cutting facet still match something, given every
 *  OTHER selection. A facet never constrains its own options — otherwise picking
 *  one chip would grey out all of its siblings and you could never widen again. */
type CrossFacet = 'connectivity' | 'regions' | 'chains' | 'walletTypes'

function validCrossFacet(probe: (opts: CatalogFilter) => Set<string>, facet: CrossFacet): Set<string> {
  const others: CatalogFilter = { ...fullSelection.value, [facet]: [] }
  return narrowByQuickFilters(probe(others), (id) =>
    filterCatalog({ ...others, [facet]: [id] }).some((v) => matchesQuickFilters(v))
  )
}

const validConnectivity = computed(() => validCrossFacet(validConnectivityFor, 'connectivity'))
const validRegions = computed(() => validCrossFacet(validRegionsFor, 'regions'))
const validChains = computed(() => validCrossFacet(validChainsFor, 'chains'))
const validWalletTypes = computed(() => validCrossFacet(validWalletTypesFor, 'walletTypes'))

function toggle<T extends string>(list: { value: T[] }, id: T) {
  const i = list.value.indexOf(id)
  if (i >= 0) list.value = list.value.filter((x) => x !== id)
  else list.value = [...list.value, id]
}

function pruneSelections() {
  selectedInstrumentTypes.value = selectedInstrumentTypes.value.filter((t) => validInstruments.value.has(t))
  selectedVenueTypes.value = selectedVenueTypes.value.filter((t) => validVenueTypes.value.has(t))
  selectedCapabilities.value = selectedCapabilities.value.filter((c) => validCapabilities.value.has(c))
  selectedConnectivity.value = selectedConnectivity.value.filter((c) => validConnectivity.value.has(c))
  selectedRegions.value = selectedRegions.value.filter((r) => validRegions.value.has(r))
  selectedChains.value = selectedChains.value.filter((c) => validChains.value.has(c))
  selectedWalletTypes.value = selectedWalletTypes.value.filter((w) => validWalletTypes.value.has(w))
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

function toggleConnectivity(id: string) {
  if (!validConnectivity.value.has(id)) return
  toggle(selectedConnectivity, id)
  pruneSelections()
}

function toggleRegion(id: string) {
  if (!validRegions.value.has(id)) return
  toggle(selectedRegions, id)
  pruneSelections()
}

function toggleChain(id: string) {
  if (!validChains.value.has(id)) return
  toggle(selectedChains, id)
  pruneSelections()
}

function toggleWalletType(id: string) {
  if (!validWalletTypes.value.has(id)) return
  toggle(selectedWalletTypes, id)
  pruneSelections()
}

function clearFilters() {
  connectedOnly.value = false
  publicOnly.value = false
  availableOnly.value = false
  fastOnly.value = false
  connectionsSearch.value = ''
  selectedCapabilities.value = []
  selectedAssetClasses.value = []
  selectedInstrumentTypes.value = []
  selectedVenueTypes.value = []
  selectedConnectivity.value = []
  selectedRegions.value = []
  selectedChains.value = []
  selectedWalletTypes.value = []
}

function toggleQuickFilter(key: 'connected' | 'public' | 'available' | 'fast') {
  if (key === 'connected') connectedOnly.value = !connectedOnly.value
  else if (key === 'public') publicOnly.value = !publicOnly.value
  else if (key === 'fast') fastOnly.value = !fastOnly.value
  else availableOnly.value = !availableOnly.value
  pruneSelections()
}

function countMatchingVenues(opts: Parameters<typeof filterCatalog>[0]) {
  return filterBySearch(filterCatalog(opts)).filter((v) => matchesQuickFilters(v)).length
}

/** Alias of the full selection — the basis every facet count is measured against. */
const baseFilterOpts = fullSelection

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

const connectivityCounts = computed(() => {
  const counts: Record<string, number> = {}
  const base = baseFilterOpts.value
  for (const c of tabConnectivity.value) {
    counts[c.id] = countMatchingVenues({ ...base, connectivity: [c.id] })
  }
  return counts
})

const regionCounts = computed(() => {
  const counts: Record<string, number> = {}
  const base = baseFilterOpts.value
  for (const r of tabRegions.value) {
    counts[r.id] = countMatchingVenues({ ...base, regions: [r.id] })
  }
  return counts
})

const chainCounts = computed(() => {
  const counts: Record<string, number> = {}
  const base = baseFilterOpts.value
  for (const c of tabChains.value) {
    counts[c.id] = countMatchingVenues({ ...base, chains: [c.id] })
  }
  return counts
})

const walletTypeCounts = computed(() => {
  const counts: Record<string, number> = {}
  const base = baseFilterOpts.value
  for (const w of tabWalletTypes.value) {
    counts[w.id] = countMatchingVenues({ ...base, walletTypes: [w.id] })
  }
  return counts
})

const selectedFacetCount = computed(
  () =>
    selectedCapabilities.value.length +
    selectedAssetClasses.value.length +
    selectedInstrumentTypes.value.length +
    selectedVenueTypes.value.length +
    selectedConnectivity.value.length +
    selectedRegions.value.length +
    selectedChains.value.length +
    selectedWalletTypes.value.length
)

const hasFilters = computed(
  () => hasQuickFilters() || normalizedSearch.value.length > 0 || selectedFacetCount.value > 0
)

const venues = computed(() =>
  filterBySearch(filterCatalog(baseFilterOpts.value)).filter((v) => matchesQuickFilters(v))
)

// CARDS IN BATCHES. The catalog is hundreds of venue cards, each a Nuxt UI composition,
// and mounting them all in one flush was the single longest task of a production boot
// (725ms, the Connections panel warming up behind the splash). A batch mounts at once
// and each idle slice adds the next: small batches while the panel is closed (nobody
// is waiting), larger ones once it is open so the list fills within a few frames.
// Sized so one batch stays under the 50ms long-task line on a mid-range machine: a card
// is ~3ms to mount (measured: 24 per slice landed as 60-80ms idle callbacks at boot).
const CARD_BATCH_CLOSED = 12
const CARD_BATCH_OPEN = 24
const cardBatch = () => (panelOpen.value ? CARD_BATCH_OPEN : CARD_BATCH_CLOSED)
const shownCards = ref(import.meta.client ? cardBatch() : Number.POSITIVE_INFINITY)
const renderedVenues = computed(() =>
  shownCards.value >= venues.value.length ? venues.value : venues.value.slice(0, shownCards.value)
)
let stopReveal: (() => void) | null = null
function revealCards() {
  stopReveal?.()
  stopReveal = null
  if (shownCards.value >= venues.value.length) return
  stopReveal = whenIdle(() => {
    stopReveal = null
    shownCards.value = Math.min(venues.value.length, shownCards.value + cardBatch())
    revealCards()
  }, 80)
}
// A new result set (search, facets, tab) starts over from one batch — the first cards
// are on screen in the same frame and the rest follow a slice apart.
watch(() => venues.value, () => { shownCards.value = Math.min(venues.value.length, cardBatch()); revealCards() })
watch(panelOpen, (open) => { if (open) revealCards() })
onMounted(revealCards)
onBeforeUnmount(() => { stopReveal?.(); stopReveal = null })

/** Search reaches across every tab: matches living on OTHER tabs, grouped by the
 *  tab that owns them. Facets are tab-specific so they don't apply here — only
 *  the search text and the quick chips narrow these groups. */
const crossTabGroups = computed(() =>
  searchOtherTabs(props.tab, normalizedSearch.value)
    .map((g) => ({ ...g, venues: g.venues.filter((v) => matchesQuickFilters(v)) }))
    .filter((g) => g.venues.length)
)

function quickChipClass(active: boolean) {
  return [
    'inline-flex h-6 shrink-0 items-center gap-1 rounded-full border px-2 text-[10px] font-medium leading-none transition',
    active
      ? 'border-primary/35 bg-primary/10 text-primary'
      : 'border-default/70 bg-default/50 text-muted hover:bg-elevated hover:text-toned'
  ]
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
  <div ref="root" class="flex flex-col gap-2">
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
    </div>

    <details
      class="catalog-filter-group"
      :open="filtersOpen"
      @toggle="filtersOpen = ($event.currentTarget as HTMLDetailsElement).open"
    >
      <summary class="catalog-filter-summary">
        <span class="flex min-w-0 items-center gap-1.5">
          <UIcon name="i-lucide-sliders-horizontal" class="size-3 shrink-0" />
          <span class="truncate">{{ $t('connections.catalog.filters') }}</span>
        </span>
        <span class="flex items-center gap-1.5">
          <span
            v-if="selectedFacetCount"
            class="rounded bg-primary/10 px-1 text-[10px] text-primary"
          >{{ selectedFacetCount }}</span>
          <UIcon name="i-lucide-chevron-down" class="catalog-filter-chevron size-3 text-dimmed" />
        </span>
      </summary>
      <div class="flex flex-col gap-1 px-1 pb-1">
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
        v-if="showCapabilityFacet"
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

      <details
        v-if="tabChains.length"
        class="catalog-filter-group"
        :open="filterGroupsOpen.chain"
        @toggle="setFilterGroupOpen('chain', $event)"
      >
        <summary class="catalog-filter-summary">
          <span class="flex min-w-0 items-center gap-1.5">
            <span class="size-1.5 shrink-0 rounded-full" :class="CATALOG_FACET_COLORS.chain.dot" />
            <span class="truncate">{{ $t('connections.catalog.chain') }}</span>
          </span>
          <span class="flex items-center gap-1.5">
            <span
              v-if="selectedChains.length"
              class="rounded bg-primary/10 px-1 text-[10px] text-primary"
            >{{ selectedChains.length }}</span>
            <UIcon name="i-lucide-chevron-down" class="catalog-filter-chevron size-3 text-dimmed" />
          </span>
        </summary>
        <div class="flex flex-wrap gap-1 px-1 pb-1 pt-0.5">
          <ConnectionsCatalogFacetHint
            v-for="c in tabChains"
            :key="c.id"
            :label="$t(chainLabelKey(c.id))"
            :description="$t(chainDescriptionKey(c.id))"
            :icon="CHAIN_ICONS[c.id]"
            :count="chainCounts[c.id]"
          >
            <span
              class="inline-flex"
              :class="!validChains.has(c.id) ? 'cursor-not-allowed' : undefined"
            >
              <button
                type="button"
                :disabled="!validChains.has(c.id)"
                :class="filterChipClass(selectedChains.includes(c.id))"
                @click="toggleChain(c.id)"
              >
                <UIcon
                  v-if="CHAIN_ICONS[c.id]"
                  :name="CHAIN_ICONS[c.id]"
                  class="size-3 shrink-0"
                />
                {{ $t(chainLabelKey(c.id)) }}
              </button>
            </span>
          </ConnectionsCatalogFacetHint>
        </div>
      </details>

      <details
        v-if="tabWalletTypes.length"
        class="catalog-filter-group"
        :open="filterGroupsOpen.walletType"
        @toggle="setFilterGroupOpen('walletType', $event)"
      >
        <summary class="catalog-filter-summary">
          <span class="flex min-w-0 items-center gap-1.5">
            <span class="size-1.5 shrink-0 rounded-full" :class="CATALOG_FACET_COLORS.wallet_type.dot" />
            <span class="truncate">{{ $t('connections.catalog.walletType') }}</span>
          </span>
          <span class="flex items-center gap-1.5">
            <span
              v-if="selectedWalletTypes.length"
              class="rounded bg-primary/10 px-1 text-[10px] text-primary"
            >{{ selectedWalletTypes.length }}</span>
            <UIcon name="i-lucide-chevron-down" class="catalog-filter-chevron size-3 text-dimmed" />
          </span>
        </summary>
        <div class="flex flex-wrap gap-1 px-1 pb-1 pt-0.5">
          <ConnectionsCatalogFacetHint
            v-for="w in tabWalletTypes"
            :key="w.id"
            :label="$t(walletTypeLabelKey(w.id))"
            :description="$t(walletTypeDescriptionKey(w.id))"
            :icon="WALLET_TYPE_ICONS[w.id]"
            :count="walletTypeCounts[w.id]"
          >
            <span
              class="inline-flex"
              :class="!validWalletTypes.has(w.id) ? 'cursor-not-allowed' : undefined"
            >
              <button
                type="button"
                :disabled="!validWalletTypes.has(w.id)"
                :class="filterChipClass(selectedWalletTypes.includes(w.id))"
                @click="toggleWalletType(w.id)"
              >
                <UIcon
                  v-if="WALLET_TYPE_ICONS[w.id]"
                  :name="WALLET_TYPE_ICONS[w.id]"
                  class="size-3 shrink-0"
                />
                {{ $t(walletTypeLabelKey(w.id)) }}
              </button>
            </span>
          </ConnectionsCatalogFacetHint>
        </div>
      </details>

      <details
        v-if="tabConnectivity.length"
        class="catalog-filter-group"
        :open="filterGroupsOpen.connectivity"
        @toggle="setFilterGroupOpen('connectivity', $event)"
      >
        <summary class="catalog-filter-summary">
          <span class="flex min-w-0 items-center gap-1.5">
            <span class="size-1.5 shrink-0 rounded-full" :class="CATALOG_FACET_COLORS.connectivity.dot" />
            <span class="truncate">{{ $t('connections.catalog.connectivity') }}</span>
          </span>
          <span class="flex items-center gap-1.5">
            <span
              v-if="selectedConnectivity.length"
              class="rounded bg-primary/10 px-1 text-[10px] text-primary"
            >{{ selectedConnectivity.length }}</span>
            <UIcon name="i-lucide-chevron-down" class="catalog-filter-chevron size-3 text-dimmed" />
          </span>
        </summary>
        <div class="flex flex-wrap gap-1 px-1 pb-1 pt-0.5">
          <ConnectionsCatalogFacetHint
            v-for="c in tabConnectivity"
            :key="c.id"
            :label="$t(connectivityLabelKey(c.id))"
            :description="$t(connectivityDescriptionKey(c.id))"
            :icon="CONNECTIVITY_ICONS[c.id]"
            :count="connectivityCounts[c.id]"
          >
            <span
              class="inline-flex"
              :class="!validConnectivity.has(c.id) ? 'cursor-not-allowed' : undefined"
            >
              <button
                type="button"
                :disabled="!validConnectivity.has(c.id)"
                :class="filterChipClass(selectedConnectivity.includes(c.id))"
                @click="toggleConnectivity(c.id)"
              >
                <UIcon
                  v-if="CONNECTIVITY_ICONS[c.id]"
                  :name="CONNECTIVITY_ICONS[c.id]"
                  class="size-3 shrink-0"
                />
                {{ $t(connectivityLabelKey(c.id)) }}
              </button>
            </span>
          </ConnectionsCatalogFacetHint>
        </div>
      </details>

      <details
        v-if="tabRegions.length"
        class="catalog-filter-group"
        :open="filterGroupsOpen.region"
        @toggle="setFilterGroupOpen('region', $event)"
      >
        <summary class="catalog-filter-summary">
          <span class="flex min-w-0 items-center gap-1.5">
            <span class="size-1.5 shrink-0 rounded-full" :class="CATALOG_FACET_COLORS.region.dot" />
            <span class="truncate">{{ $t('connections.catalog.region') }}</span>
          </span>
          <span class="flex items-center gap-1.5">
            <span
              v-if="selectedRegions.length"
              class="rounded bg-primary/10 px-1 text-[10px] text-primary"
            >{{ selectedRegions.length }}</span>
            <UIcon name="i-lucide-chevron-down" class="catalog-filter-chevron size-3 text-dimmed" />
          </span>
        </summary>
        <div class="flex flex-wrap gap-1 px-1 pb-1 pt-0.5">
          <ConnectionsCatalogFacetHint
            v-for="r in tabRegions"
            :key="r.id"
            :label="$t(regionLabelKey(r.id))"
            :description="$t(regionDescriptionKey(r.id))"
            :icon="REGION_ICONS[r.id]"
            :count="regionCounts[r.id]"
          >
            <span
              class="inline-flex"
              :class="!validRegions.has(r.id) ? 'cursor-not-allowed' : undefined"
            >
              <button
                type="button"
                :disabled="!validRegions.has(r.id)"
                :class="filterChipClass(selectedRegions.includes(r.id))"
                @click="toggleRegion(r.id)"
              >
                <UIcon
                  v-if="REGION_ICONS[r.id]"
                  :name="REGION_ICONS[r.id]"
                  class="size-3 shrink-0"
                />
                {{ $t(regionLabelKey(r.id)) }}
              </button>
            </span>
          </ConnectionsCatalogFacetHint>
        </div>
      </details>
      </div>
    </details>

    <div class="h-px bg-default" />

    <TransitionGroup
      v-if="venues.length"
      name="venue-list"
      tag="div"
      class="relative gap-1.5"
      :class="venueGridCols > 1
        ? [
            'grid items-stretch',
            venueGridCols === 4 ? 'grid-cols-4' : venueGridCols === 3 ? 'grid-cols-3' : 'grid-cols-2',
            'venue-list-grid'
          ]
        : 'flex flex-col venue-list-stack'"
    >
      <!-- v-show while the panel is CLOSED: TransitionGroup reads every child's rect on
           each re-render to animate moves, except children hidden by v-show. With the
           panel closed the list re-rendered behind the boot (catalog, connections and
           facets arriving) and each render forced a layout of the whole document for
           cards inside a content-visibility: hidden subtree — a 120ms task per boot. -->
      <ConnectionsVenueCard
        v-for="v in renderedVenues"
        v-show="panelOpen"
        :key="v.id"
        :venue="v"
        :layout="venueCardLayout"
        :connection-count="connectionCount(v.id)"
        :connected="connected(v.id)"
        @select="selectedVenueId = v.id"
      />
    </TransitionGroup>

    <template v-if="crossTabGroups.length">
      <p
        v-if="!venues.length"
        class="px-1 pt-1 text-[11px] leading-snug text-muted"
        role="status"
      >
        {{ $t('connections.catalog.noResultsTab') }}
      </p>
      <ConnectionsCatalogCrossTab
        :groups="crossTabGroups"
        :grid-cols="venueGridCols"
        :layout="venueCardLayout"
      />
    </template>

    <Transition name="venue-empty">
      <div
        v-if="!venues.length && !crossTabGroups.length"
        class="catalog-empty flex flex-col items-center gap-3 px-2 py-8 text-center"
        role="status"
      >
        <div class="catalog-empty-art relative" aria-hidden="true">
          <span class="catalog-empty-glow" />
          <svg
            class="catalog-empty-svg relative mx-auto block"
            viewBox="0 0 160 120"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
          >
            <!-- Soft search radar -->
            <circle
              class="catalog-empty-radar"
              cx="80"
              cy="60"
              r="42"
              stroke="var(--ui-border)"
              stroke-width="1"
              stroke-dasharray="3 7"
              stroke-opacity="0.55"
            />
            <circle
              class="catalog-empty-radar catalog-empty-radar--inner"
              cx="80"
              cy="60"
              r="26"
              stroke="var(--ui-border)"
              stroke-width="1"
              stroke-dasharray="2 5"
              stroke-opacity="0.4"
            />
            <path
              class="catalog-empty-sweep"
              d="M80 60 L80 18 A42 42 0 0 1 118 42 Z"
              fill="color-mix(in oklch, var(--ui-primary) 18%, transparent)"
            />

            <!-- Left plug (male) -->
            <g class="catalog-empty-plug catalog-empty-plug--left">
              <rect
                x="18"
                y="46"
                width="28"
                height="28"
                rx="7"
                fill="color-mix(in oklch, var(--ui-bg-elevated, var(--ui-bg)) 80%, transparent)"
                stroke="var(--ui-primary)"
                stroke-width="1.5"
                stroke-opacity="0.65"
              />
              <path
                d="M46 54h10M46 66h10"
                stroke="var(--ui-primary)"
                stroke-width="2.4"
                stroke-linecap="round"
                stroke-opacity="0.85"
              />
              <circle cx="28" cy="56" r="2" fill="var(--ui-primary)" fill-opacity="0.55" />
              <circle cx="28" cy="64" r="2" fill="var(--ui-primary)" fill-opacity="0.55" />
            </g>

            <!-- Right socket (female) -->
            <g class="catalog-empty-plug catalog-empty-plug--right">
              <rect
                x="114"
                y="46"
                width="28"
                height="28"
                rx="7"
                fill="color-mix(in oklch, var(--ui-bg-elevated, var(--ui-bg)) 80%, transparent)"
                stroke="var(--ui-primary)"
                stroke-width="1.5"
                stroke-opacity="0.65"
              />
              <path
                d="M104 54h10M104 66h10"
                stroke="var(--ui-primary)"
                stroke-width="2.4"
                stroke-linecap="round"
                stroke-opacity="0.45"
              />
              <rect
                x="120"
                y="53"
                width="8"
                height="5"
                rx="1.5"
                fill="var(--ui-primary)"
                fill-opacity="0.35"
              />
              <rect
                x="120"
                y="62"
                width="8"
                height="5"
                rx="1.5"
                fill="var(--ui-primary)"
                fill-opacity="0.35"
              />
            </g>

            <!-- Missed spark in the gap -->
            <g class="catalog-empty-miss">
              <path
                d="M76 52l2.2 5.5 5.5 2.2-5.5 2.2-2.2 5.5-2.2-5.5-5.5-2.2 5.5-2.2z"
                fill="var(--ui-primary)"
                fill-opacity="0.85"
              />
              <circle cx="80" cy="60" r="14" stroke="var(--ui-primary)" stroke-opacity="0.25" stroke-width="1" class="catalog-empty-ping" />
            </g>

            <!-- Floating particles -->
            <circle class="catalog-empty-dot catalog-empty-dot--1" cx="52" cy="28" r="2" fill="var(--ui-primary)" fill-opacity="0.7" />
            <circle class="catalog-empty-dot catalog-empty-dot--2" cx="118" cy="30" r="1.6" fill="var(--ui-primary)" fill-opacity="0.55" />
            <circle class="catalog-empty-dot catalog-empty-dot--3" cx="64" cy="96" r="1.8" fill="var(--ui-primary)" fill-opacity="0.5" />
            <circle class="catalog-empty-dot catalog-empty-dot--4" cx="108" cy="94" r="2.1" fill="var(--ui-primary)" fill-opacity="0.65" />
          </svg>
        </div>

        <div class="flex max-w-[14rem] flex-col items-center gap-1">
          <p class="text-[13px] font-semibold tracking-tight text-highlighted">
            {{ $t('connections.catalog.noResults') }}
          </p>
          <p class="text-[11px] leading-snug text-muted">
            {{ $t('connections.catalog.noResultsHint') }}
          </p>
        </div>

        <button
          v-if="hasFilters"
          type="button"
          class="inline-flex items-center gap-1.5 rounded-full border border-primary/30 bg-primary/10 px-2.5 py-1 text-[11px] font-medium text-primary transition hover:bg-primary/15"
          @click="clearFilters"
        >
          <UIcon name="i-lucide-filter-x" class="size-3 shrink-0" />
          {{ $t('connections.catalog.clearFilters') }}
        </button>
      </div>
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

.venue-list-stack > .venue-list-leave-active {
  position: absolute;
  width: 100%;
}

.venue-list-grid > .venue-list-leave-active {
  /* Stay in the grid cell while fading — absolute + width:100% collapses columns. */
  opacity: 0;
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

.catalog-empty {
  animation: catalog-empty-in 0.45s cubic-bezier(0.22, 1, 0.36, 1) both;
}

@keyframes catalog-empty-in {
  from {
    opacity: 0;
    transform: translateY(8px) scale(0.98);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

.catalog-empty-art {
  width: 9.5rem;
}

.catalog-empty-svg {
  width: 100%;
  height: auto;
  overflow: visible;
}

.catalog-empty-glow {
  position: absolute;
  inset: 18% 12%;
  border-radius: 9999px;
  background: color-mix(in oklch, var(--ui-primary) 28%, transparent);
  filter: blur(22px);
  animation: catalog-empty-glow-pulse 3.2s ease-in-out infinite;
}

@keyframes catalog-empty-glow-pulse {
  0%,
  100% {
    opacity: 0.45;
    transform: scale(0.92);
  }
  50% {
    opacity: 0.85;
    transform: scale(1.08);
  }
}

.catalog-empty-radar {
  transform-origin: 80px 60px;
  animation: catalog-empty-spin 18s linear infinite;
}

.catalog-empty-radar--inner {
  animation-duration: 11s;
  animation-direction: reverse;
}

@keyframes catalog-empty-spin {
  to {
    transform: rotate(360deg);
  }
}

.catalog-empty-sweep {
  transform-origin: 80px 60px;
  animation: catalog-empty-spin 4.5s linear infinite;
}

.catalog-empty-plug {
  transform-box: fill-box;
  transform-origin: center;
}

.catalog-empty-plug--left {
  animation: catalog-empty-plug-left 2.8s ease-in-out infinite;
}

.catalog-empty-plug--right {
  animation: catalog-empty-plug-right 2.8s ease-in-out infinite;
}

@keyframes catalog-empty-plug-left {
  0%,
  100% {
    transform: translateX(0);
  }
  45% {
    transform: translateX(10px);
  }
  55% {
    transform: translateX(8px);
  }
}

@keyframes catalog-empty-plug-right {
  0%,
  100% {
    transform: translateX(0);
  }
  45% {
    transform: translateX(-10px);
  }
  55% {
    transform: translateX(-8px);
  }
}

.catalog-empty-miss {
  transform-origin: 80px 60px;
  animation: catalog-empty-miss-pop 2.8s ease-in-out infinite;
}

@keyframes catalog-empty-miss-pop {
  0%,
  38%,
  62%,
  100% {
    opacity: 0;
    transform: scale(0.4);
  }
  48%,
  52% {
    opacity: 1;
    transform: scale(1);
  }
}

.catalog-empty-ping {
  transform-origin: 80px 60px;
  animation: catalog-empty-ping 2.8s ease-out infinite;
}

@keyframes catalog-empty-ping {
  0%,
  42% {
    opacity: 0;
    transform: scale(0.4);
  }
  48% {
    opacity: 0.7;
    transform: scale(0.7);
  }
  70% {
    opacity: 0;
    transform: scale(1.6);
  }
  100% {
    opacity: 0;
    transform: scale(1.6);
  }
}

.catalog-empty-dot {
  animation: catalog-empty-dot-float 3.4s ease-in-out infinite;
}

.catalog-empty-dot--1 {
  animation-delay: 0s;
}

.catalog-empty-dot--2 {
  animation-delay: 0.5s;
}

.catalog-empty-dot--3 {
  animation-delay: 1s;
}

.catalog-empty-dot--4 {
  animation-delay: 1.5s;
}

@keyframes catalog-empty-dot-float {
  0%,
  100% {
    opacity: 0.35;
    transform: translateY(0);
  }
  50% {
    opacity: 0.95;
    transform: translateY(-4px);
  }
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

  .catalog-empty,
  .catalog-empty-glow,
  .catalog-empty-radar,
  .catalog-empty-sweep,
  .catalog-empty-plug--left,
  .catalog-empty-plug--right,
  .catalog-empty-miss,
  .catalog-empty-ping,
  .catalog-empty-dot {
    animation: none;
  }

  .catalog-empty-miss {
    opacity: 0.7;
  }
}
</style>
