<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import {
  ASSET_CLASSES,
  INSTRUMENT_TYPES,
  filterCatalog,
  validInstrumentTypesFor
} from '~/utils/connectionCatalog'
import { useConnectors } from '~/composables/useConnectors'
import { useConnectorsPanel } from '~/composables/useConnectorsPanel'

const { ensureLoaded, connectionsForVenue } = useConnectors()
const { selectedVenueId } = useConnectorsPanel()

onMounted(ensureLoaded)

const selectedAssetClasses = ref<string[]>([])
const selectedInstrumentTypes = ref<string[]>([])

// Instrument types valid for the chosen asset classes — others are disabled to
// suppress empty filter combinations (per connections_meta principles).
const validInstruments = computed(() => validInstrumentTypesFor(selectedAssetClasses.value))

const hasFilters = computed(
  () => selectedAssetClasses.value.length > 0 || selectedInstrumentTypes.value.length > 0
)

function toggle(list: typeof selectedAssetClasses, id: string) {
  const i = list.value.indexOf(id)
  if (i >= 0) list.value = list.value.filter((x) => x !== id)
  else list.value = [...list.value, id]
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
  selectedAssetClasses.value = []
  selectedInstrumentTypes.value = []
}

const venues = computed(() =>
  filterCatalog({
    assetClasses: selectedAssetClasses.value,
    instrumentTypes: selectedInstrumentTypes.value
  })
)
</script>

<template>
  <div class="flex flex-col gap-2">
    <!-- Asset class facet -->
    <div class="flex flex-col gap-1">
      <span class="px-0.5 text-[10px] font-medium uppercase tracking-wide text-dimmed">
        {{ $t('connectors.catalog.assetClass') }}
      </span>
      <div class="flex flex-wrap gap-1">
        <button
          v-for="ac in ASSET_CLASSES"
          :key="ac.id"
          type="button"
          class="rounded-full border px-2 py-0.5 text-[11px] transition"
          :class="selectedAssetClasses.includes(ac.id)
            ? 'border-primary bg-primary/15 text-primary'
            : 'border-default text-muted hover:bg-elevated'"
          @click="toggleAssetClass(ac.id)"
        >{{ ac.name }}</button>
      </div>
    </div>

    <!-- Instrument type facet -->
    <div class="flex flex-col gap-1">
      <span class="px-0.5 text-[10px] font-medium uppercase tracking-wide text-dimmed">
        {{ $t('connectors.catalog.instrumentType') }}
      </span>
      <div class="flex flex-wrap gap-1">
        <button
          v-for="it in INSTRUMENT_TYPES"
          :key="it.id"
          type="button"
          :disabled="!validInstruments.has(it.id)"
          class="rounded-full border px-2 py-0.5 text-[11px] transition disabled:cursor-not-allowed disabled:opacity-30"
          :class="selectedInstrumentTypes.includes(it.id)
            ? 'border-primary bg-primary/15 text-primary'
            : 'border-default text-muted hover:bg-elevated'"
          @click="toggleInstrumentType(it.id)"
        >{{ it.label }}</button>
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
