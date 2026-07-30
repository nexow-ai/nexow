<script setup lang="ts">
// The APIs tab: browse the ~700 keyless public APIs the `public_apis` connector
// covers. These are directory ENTRIES, not venues — none of them is connectable
// and none needs a credential, so this list is deliberately not a venue catalog:
// no connect buttons, no status, just "what can I call, and where are its docs".
//
// The 150KB directory JSON is loaded on first mount (see loadPublicApiDirectory)
// rather than bundled with the panel, and the list renders in pages so opening
// the tab never mounts 700 rows at once.

import { computed, onMounted, ref, watch } from 'vue'
import { CATALOG_FACET_COLORS, PUBLIC_APIS_VENUE_ID } from '~/connections/connectionCatalog'
import {
  countByCategory,
  filterPublicApis,
  loadPublicApiDirectory,
  type PublicApi,
  type PublicApiCategory
} from '~/connections/publicApiDirectory'
import { useConnectionsPanel } from '~/composables/connections/useConnectionsPanel'

const { selectedVenueId } = useConnectionsPanel()

const apis = ref<PublicApi[]>([])
const categories = ref<PublicApiCategory[]>([])
const total = ref(0)
const loading = ref(true)
const loadError = ref(false)

const searchQuery = ref('')
const selectedCategories = ref<string[]>([])
/** CORS is irrelevant to ctx.data.http() (it proxies server-side) — it only marks
 *  which APIs a future browser-direct mode could call without a proxy. */
const corsOnly = ref(false)
const categoriesOpen = ref(false)

/** How many rows are mounted. Grows on demand — see PAGE_SIZE. */
const PAGE_SIZE = 60
const shown = ref(PAGE_SIZE)

onMounted(async () => {
  try {
    const dir = await loadPublicApiDirectory()
    apis.value = dir.apis
    categories.value = dir.categories
    total.value = dir.count
  } catch {
    loadError.value = true
  } finally {
    loading.value = false
  }
})

const corsFilter = computed<PublicApi['cors'][]>(() => (corsOnly.value ? ['yes'] : []))

/** Everything except the category facet — the basis for the category counts, so a
 *  chip shows how many results it would ADD to the current search, not its total. */
const preCategory = computed(() =>
  filterPublicApis(apis.value, { search: searchQuery.value, cors: corsFilter.value })
)

const results = computed(() =>
  selectedCategories.value.length
    ? preCategory.value.filter((a) => selectedCategories.value.includes(a.category))
    : preCategory.value
)

const categoryCounts = computed(() => countByCategory(preCategory.value))

/** Categories that still have a match, so the list never offers a dead chip. */
const visibleCategories = computed(() =>
  categories.value.filter((c) => (categoryCounts.value[c.id] ?? 0) > 0 || selectedCategories.value.includes(c.id))
)

const visible = computed(() => results.value.slice(0, shown.value))
const remaining = computed(() => Math.max(0, results.value.length - visible.value.length))

// Any filter change starts the list over — otherwise a narrowed result set keeps
// the previous page size and silently looks "already fully expanded".
watch([searchQuery, selectedCategories, corsOnly], () => {
  shown.value = PAGE_SIZE
})

const hasFilters = computed(
  () => !!searchQuery.value.trim() || selectedCategories.value.length > 0 || corsOnly.value
)

function toggleCategory(id: string) {
  const i = selectedCategories.value.indexOf(id)
  if (i >= 0) selectedCategories.value = selectedCategories.value.filter((c) => c !== id)
  else selectedCategories.value = [...selectedCategories.value, id]
}

function clearFilters() {
  searchQuery.value = ''
  selectedCategories.value = []
  corsOnly.value = false
}

function categoryName(id: string): string {
  return categories.value.find((c) => c.id === id)?.name ?? id
}

function quickChipClass(active: boolean) {
  return [
    'inline-flex h-6 shrink-0 items-center gap-1 rounded-full border px-2 text-[10px] font-medium leading-none transition',
    active
      ? 'border-primary/35 bg-primary/10 text-primary'
      : 'border-default/70 bg-default/50 text-muted hover:bg-elevated hover:text-toned'
  ]
}

function filterChipClass(active: boolean) {
  return [
    'inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] leading-4 transition',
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
          <span
            class="inline-flex h-6 shrink-0 items-center gap-1 rounded-full border border-success/35 bg-success/10 px-2 text-[10px] font-medium leading-none text-success"
          >
            <UIcon name="i-lucide-key-round" class="size-2.5 shrink-0" />
            {{ $t('connections.apis.keyless') }}
          </span>
          <button
            type="button"
            :class="quickChipClass(corsOnly)"
            :aria-pressed="corsOnly"
            @click="corsOnly = !corsOnly"
          >
            <UIcon name="i-lucide-globe" class="size-2.5 shrink-0" />
            {{ $t('connections.apis.corsOnly') }}
          </button>
        </div>
        <div class="flex shrink-0 items-center gap-1.5 pe-0.5">
          <span class="text-[10px] tabular-nums text-dimmed">{{ results.length }}</span>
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
        :placeholder="$t('connections.apis.search')"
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
            @click="searchQuery = ''"
          />
        </template>
      </UInput>
    </div>

    <details
      v-if="visibleCategories.length"
      class="catalog-filter-group"
      :open="categoriesOpen"
      @toggle="categoriesOpen = ($event.currentTarget as HTMLDetailsElement).open"
    >
      <summary class="catalog-filter-summary">
        <span class="flex min-w-0 items-center gap-1.5">
          <span class="size-1.5 shrink-0 rounded-full" :class="CATALOG_FACET_COLORS.capability.dot" />
          <span class="truncate">{{ $t('connections.apis.category') }}</span>
        </span>
        <span class="flex items-center gap-1.5">
          <span
            v-if="selectedCategories.length"
            class="rounded bg-primary/10 px-1 text-[10px] text-primary"
          >{{ selectedCategories.length }}</span>
          <UIcon name="i-lucide-chevron-down" class="catalog-filter-chevron size-3 text-dimmed" />
        </span>
      </summary>
      <div class="flex flex-wrap gap-1 px-1 pb-1 pt-0.5">
        <button
          v-for="c in visibleCategories"
          :key="c.id"
          type="button"
          :class="filterChipClass(selectedCategories.includes(c.id))"
          @click="toggleCategory(c.id)"
        >
          {{ c.name }}
          <span class="tabular-nums text-dimmed">{{ categoryCounts[c.id] ?? 0 }}</span>
        </button>
      </div>
    </details>

    <div class="h-px bg-default" />

    <div v-if="loading" class="flex flex-col gap-1.5" aria-busy="true">
      <div v-for="i in 6" :key="i" class="h-14 animate-pulse rounded-lg bg-elevated/40" />
    </div>

    <p v-else-if="loadError" class="px-2 py-6 text-center text-[11px] text-muted">
      {{ $t('connections.apis.loadError') }}
    </p>

    <template v-else>
      <a
        v-for="api in visible"
        :key="`${api.category}/${api.name}`"
        :href="api.url"
        target="_blank"
        rel="noopener noreferrer"
        class="api-row flex flex-col gap-1 rounded-lg border border-default/70 p-2 transition hover:border-primary/40 hover:bg-elevated/40"
      >
        <div class="flex min-w-0 items-center gap-1.5">
          <span class="truncate text-sm font-medium text-highlighted">{{ api.name }}</span>
          <UIcon name="i-lucide-external-link" class="size-3 shrink-0 text-dimmed" />
          <span class="ms-auto flex shrink-0 items-center gap-1">
            <UTooltip v-if="api.cors === 'yes'" :text="$t('connections.apis.corsYes')">
              <UIcon name="i-lucide-globe" class="size-3 text-success" />
            </UTooltip>
            <span class="rounded bg-elevated px-1 py-px text-[9px] uppercase tracking-wide text-dimmed">
              {{ categoryName(api.category) }}
            </span>
          </span>
        </div>
        <p class="line-clamp-2 text-[11px] leading-snug text-muted">{{ api.description }}</p>
      </a>

      <button
        v-if="remaining"
        type="button"
        class="inline-flex items-center justify-center gap-1.5 rounded-lg border border-default/70 px-2 py-1.5 text-[11px] text-muted transition hover:border-primary/40 hover:text-toned"
        @click="shown += PAGE_SIZE"
      >
        <UIcon name="i-lucide-chevron-down" class="size-3 shrink-0" />
        {{ $t('connections.apis.showMore', { count: remaining }) }}
      </button>

      <div
        v-if="!results.length"
        class="flex flex-col items-center gap-2 px-2 py-8 text-center"
        role="status"
      >
        <UIcon name="i-lucide-search-x" class="size-6 text-dimmed" />
        <p class="text-[13px] font-semibold tracking-tight text-highlighted">
          {{ $t('connections.apis.noResults') }}
        </p>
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

      <p class="px-1 pt-1 text-[10px] leading-snug text-dimmed">
        {{ $t('connections.apis.footnote', { total }) }}
        <button
          type="button"
          class="text-primary hover:underline"
          @click="selectedVenueId = PUBLIC_APIS_VENUE_ID"
        >
          {{ $t('connections.apis.viewConnector') }}
        </button>
      </p>
    </template>
  </div>
</template>

<style scoped>
/* Shared with ConnectionsCatalog's facet groups — same collapsible affordance. */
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

.api-row {
  animation: api-row-in 0.18s ease both;
}

@keyframes api-row-in {
  from {
    opacity: 0;
    transform: translateY(4px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

@media (prefers-reduced-motion: reduce) {
  .api-row {
    animation: none;
  }
}
</style>
