<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import {
  ASSET_CLASSES,
  ASSET_CLASS_ICONS,
  assetClassDescriptionKey,
  CAPABILITIES,
  CAPABILITY_ICONS,
  capabilityDescriptionKey,
  INSTRUMENT_TYPES,
  INSTRUMENT_TYPE_ICONS,
  instrumentTypeDescriptionKey,
  filterCatalog,
  validInstrumentTypesFor,
  type Capability
} from '~/connectors/connectionCatalog'
import { useConnectors } from '~/composables/connections/useConnectors'
import { useConnectorsPanel } from '~/composables/connections/useConnectorsPanel'

const { ensureLoaded, connectionsForVenue } = useConnectors()
const { selectedVenueId } = useConnectorsPanel()

onMounted(ensureLoaded)

const selectedCapabilities = ref<Capability[]>([])
const selectedAssetClasses = ref<string[]>([])
const selectedInstrumentTypes = ref<string[]>([])

// 'data' -> 'connectors.catalog.capabilityData', etc. (locale-reactive via $t).
function capabilityKey(cap: Capability): string {
  return `connectors.catalog.capability${cap.charAt(0).toUpperCase()}${cap.slice(1)}`
}

// Database connectors carry no asset class / instrument type, so when the filter
// is narrowed to DB-only those market facets are irrelevant — hide them.
const showMarketFacets = computed(
  () => !(selectedCapabilities.value.length === 1 && selectedCapabilities.value[0] === 'db')
)

// Instrument types valid for the chosen asset classes — others are disabled to
// suppress empty filter combinations (per connections_meta principles).
const validInstruments = computed(() => validInstrumentTypesFor(selectedAssetClasses.value))

const hasFilters = computed(
  () =>
    selectedCapabilities.value.length > 0 ||
    selectedAssetClasses.value.length > 0 ||
    selectedInstrumentTypes.value.length > 0
)

function toggle<T extends string>(list: { value: T[] }, id: T) {
  const i = list.value.indexOf(id)
  if (i >= 0) list.value = list.value.filter((x) => x !== id)
  else list.value = [...list.value, id]
}

function toggleCapability(id: Capability) {
  toggle(selectedCapabilities, id)
}

function toggleAssetClass(id: string) {
  toggle(selectedAssetClasses, id)
  // Drop any now-invalid instrument selections.
  const valid = validInstrumentTypesFor(selectedAssetClasses.value)
  selectedInstrumentTypes.value = selectedInstrumentTypes.value.filter((t) => valid.has(t))
}

function toggleInstrumentType(id: string) {
  if (!validInstruments.value.has(id)) return
  toggle(selectedInstrumentTypes, id)
}

function clearFilters() {
  selectedCapabilities.value = []
  selectedAssetClasses.value = []
  selectedInstrumentTypes.value = []
}

const venues = computed(() =>
  filterCatalog({
    // When the market facets are hidden (DB-only), don't apply them.
    assetClasses: showMarketFacets.value ? selectedAssetClasses.value : [],
    instrumentTypes: showMarketFacets.value ? selectedInstrumentTypes.value : [],
    capabilities: selectedCapabilities.value
  })
)
</script>

<template>
  <div class="flex flex-col gap-2">
    <!-- Asset class facet -->
    <div v-if="showMarketFacets" class="flex flex-col gap-1">
      <span class="px-0.5 text-[10px] font-medium uppercase tracking-wide text-dimmed">
        {{ $t('connectors.catalog.assetClass') }}
      </span>
      <div class="flex flex-wrap gap-1">
        <SidebarCatalogFacetHint
          v-for="ac in ASSET_CLASSES"
          :key="ac.id"
          :label="ac.name"
          :description="$t(assetClassDescriptionKey(ac.id))"
          :icon="ASSET_CLASS_ICONS[ac.id]"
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
        </SidebarCatalogFacetHint>
      </div>
    </div>

    <!-- Instrument type facet -->
    <div v-if="showMarketFacets" class="flex flex-col gap-1">
      <span class="px-0.5 text-[10px] font-medium uppercase tracking-wide text-dimmed">
        {{ $t('connectors.catalog.instrumentType') }}
      </span>
      <div class="flex flex-wrap gap-1">
        <SidebarCatalogFacetHint
          v-for="it in INSTRUMENT_TYPES"
          :key="it.id"
          :label="it.label"
          :description="$t(instrumentTypeDescriptionKey(it.id))"
          :icon="INSTRUMENT_TYPE_ICONS[it.id]"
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
        </SidebarCatalogFacetHint>
      </div>
    </div>

    <!-- Capability facet (data / trading / db) -->
    <div class="flex flex-col gap-1">
      <span class="px-0.5 text-[10px] font-medium uppercase tracking-wide text-dimmed">
        {{ $t('connectors.catalog.capability') }}
      </span>
      <div class="flex flex-wrap gap-1">
        <SidebarCatalogFacetHint
          v-for="cap in CAPABILITIES"
          :key="cap"
          :label="$t(capabilityKey(cap))"
          :description="$t(capabilityDescriptionKey(cap))"
          :icon="CAPABILITY_ICONS[cap]"
        >
          <button
            type="button"
            class="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] transition"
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
            {{ $t(capabilityKey(cap)) }}
          </button>
        </SidebarCatalogFacetHint>
      </div>
    </div>

    <div v-if="hasFilters" class="flex items-center justify-between px-0.5">
      <span class="text-[11px] text-dimmed">{{ venues.length }}</span>
      <button type="button" class="text-[11px] text-primary hover:underline" @click="clearFilters">
        {{ $t('connectors.catalog.clearFilters') }}
      </button>
    </div>

    <div class="h-px bg-default" />

    <!-- Venue list -->
    <div v-if="venues.length" class="flex flex-col gap-1.5">
      <SidebarVenueCard
        v-for="v in venues"
        :key="v.id"
        :venue="v"
        :connection-count="connectionsForVenue(v.id).length"
        @select="selectedVenueId = v.id"
      />
    </div>
    <p v-else class="px-1 py-6 text-center text-xs text-dimmed">
      {{ $t('connectors.catalog.noResults') }}
    </p>
  </div>
</template>
