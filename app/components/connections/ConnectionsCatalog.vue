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
  type ConnectionsTab
} from '~/connections/connectionCatalog'
import { useConnections } from '~/composables/connections/useConnections'
import { useConnectionsPanel } from '~/composables/connections/useConnectionsPanel'

const props = defineProps<{
  tab: ConnectionsTab
}>()

const { ensureLoaded, connectionsForVenue } = useConnections()
const { selectedVenueId } = useConnectionsPanel()

onMounted(ensureLoaded)

const selectedCapabilities = ref<Capability[]>([])
const selectedAssetClasses = ref<string[]>([])
const selectedInstrumentTypes = ref<string[]>([])
const selectedVenueTypes = ref<string[]>([])
const connectedOnly = ref(false)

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
  : DATA_CAPABILITIES
)

// Finance and Socials both browse by provider type; the Data tab does not.
const tabVenueTypes = computed(() =>
  props.tab === 'socials' ? SOCIAL_VENUE_TYPES
  : props.tab === 'finance' ? FINANCE_VENUE_TYPES
  : []
)

const showVenueTypeFacet = computed(() => props.tab === 'finance' || props.tab === 'socials')

const validInstruments = computed(() => validInstrumentTypesFor(selectedAssetClasses.value))

const marketAssetClasses = computed(() =>
  showMarketFacets.value ? selectedAssetClasses.value : []
)
const marketInstrumentTypes = computed(() =>
  showMarketFacets.value ? selectedInstrumentTypes.value : []
)

function narrowByConnected<T extends string>(ids: Set<T>, matches: (id: T) => boolean): Set<T> {
  if (!connectedOnly.value) return ids
  const narrowed = new Set<T>()
  for (const id of ids) {
    if (matches(id)) narrowed.add(id)
  }
  return narrowed
}

const validVenueTypes = computed(() =>
  narrowByConnected(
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
      }).some((v) => connectionsForVenue(v.id).length > 0)
  )
)

const validCapabilities = computed(() =>
  narrowByConnected(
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
      }).some((v) => connectionsForVenue(v.id).length > 0)
  )
)

const hasFilters = computed(
  () =>
    connectedOnly.value ||
    selectedCapabilities.value.length > 0 ||
    selectedAssetClasses.value.length > 0 ||
    selectedInstrumentTypes.value.length > 0 ||
    selectedVenueTypes.value.length > 0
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
  selectedCapabilities.value = []
  selectedAssetClasses.value = []
  selectedInstrumentTypes.value = []
  selectedVenueTypes.value = []
}

function toggleConnectedOnly() {
  connectedOnly.value = !connectedOnly.value
  pruneSelections()
}

function countMatchingVenues(opts: Parameters<typeof filterCatalog>[0]) {
  const list = filterCatalog(opts)
  if (!connectedOnly.value) return list.length
  return list.filter((v) => connectionsForVenue(v.id).length > 0).length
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

const venues = computed(() => {
  const list = filterCatalog(baseFilterOpts.value)
  if (!connectedOnly.value) return list
  return list.filter((v) => connectionsForVenue(v.id).length > 0)
})
</script>

<template>
  <div class="flex flex-col gap-2">
    <!-- Provider type facet -->
    <div v-if="showVenueTypeFacet" class="flex flex-col gap-1">
      <span class="flex items-center gap-1.5 px-0.5 text-[10px] font-medium uppercase tracking-wide text-dimmed">
        <span
          class="size-1.5 shrink-0 rounded-full"
          :class="CATALOG_FACET_COLORS.venue_type.dot"
          aria-hidden="true"
        />
        {{ $t('connections.catalog.venueType') }}
      </span>
      <div class="flex flex-wrap gap-1">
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
              class="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] transition disabled:cursor-not-allowed disabled:opacity-30"
              :class="selectedVenueTypes.includes(vt.id)
                ? 'border-primary bg-primary/15 text-primary'
                : 'border-default text-muted hover:bg-elevated'"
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
    </div>

    <!-- Capability facet -->
    <div class="flex flex-col gap-1">
      <span class="flex items-center gap-1.5 px-0.5 text-[10px] font-medium uppercase tracking-wide text-dimmed">
        <span
          class="size-1.5 shrink-0 rounded-full"
          :class="CATALOG_FACET_COLORS.capability.dot"
          aria-hidden="true"
        />
        {{ $t('connections.catalog.capability') }}
      </span>
      <div class="flex flex-wrap gap-1">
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
              class="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] transition disabled:cursor-not-allowed disabled:opacity-30"
              :class="selectedCapabilities.includes(cap)
                ? 'border-primary bg-primary/15 text-primary'
                : 'border-default text-muted hover:bg-elevated'"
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
    </div>

    <!-- Asset class facet -->
    <div v-if="showMarketFacets" class="flex flex-col gap-1">
      <span class="flex items-center gap-1.5 px-0.5 text-[10px] font-medium uppercase tracking-wide text-dimmed">
        <span
          class="size-1.5 shrink-0 rounded-full"
          :class="CATALOG_FACET_COLORS.asset_class.dot"
          aria-hidden="true"
        />
        {{ $t('connections.catalog.assetClass') }}
      </span>
      <div class="flex flex-wrap gap-1">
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
            class="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] transition"
            :class="selectedAssetClasses.includes(ac.id)
              ? 'border-primary bg-primary/15 text-primary'
              : 'border-default text-muted hover:bg-elevated'"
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
    </div>

    <!-- Instrument type facet -->
    <div v-if="showMarketFacets" class="flex flex-col gap-1">
      <span class="flex items-center gap-1.5 px-0.5 text-[10px] font-medium uppercase tracking-wide text-dimmed">
        <span
          class="size-1.5 shrink-0 rounded-full"
          :class="CATALOG_FACET_COLORS.instrument_type.dot"
          aria-hidden="true"
        />
        {{ $t('connections.catalog.instrumentType') }}
      </span>
      <div class="flex flex-wrap gap-1">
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
              class="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] transition disabled:cursor-not-allowed disabled:opacity-30"
              :class="selectedInstrumentTypes.includes(it.id)
                ? 'border-primary bg-primary/15 text-primary'
                : 'border-default text-muted hover:bg-elevated'"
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
    </div>

    <div class="flex flex-wrap gap-1 px-0.5">
      <button
        type="button"
        class="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] transition"
        :class="connectedOnly
          ? 'border-primary bg-primary/15 text-primary'
          : 'border-default text-muted hover:bg-elevated'"
        @click="toggleConnectedOnly"
      >
        <UIcon name="i-lucide-plug" class="size-3 shrink-0" />
        {{ $t('connections.catalog.connectedOnly') }}
      </button>
    </div>

    <div v-if="hasFilters" class="flex items-center justify-between px-0.5">
      <span class="text-[11px] text-dimmed">{{ venues.length }}</span>
      <button type="button" class="text-[11px] text-primary hover:underline" @click="clearFilters">
        {{ $t('connections.catalog.clearFilters') }}
      </button>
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
