<script setup lang="ts">
// A collection's rows, as one card: a header (collection, live, refresh, export), a one-field equality filter, the server-paged UTable with sortable headers and
// typed cells, and a "1–50 of 230" footer. A failed read shows in place with Retry rather
// than as an empty table. Presentational — the Data tab owns the query; this emits what
// the user asked for.
import { h } from 'vue'
import type { TableColumn } from '@nuxt/ui'
import type { AppDataFilter, AppDataRow, AppDataSort } from '~/composables/widgets/useWidgetAppData'
import type { FieldType } from '~/widgets/apps/manifest'
import { formatRelativeTime } from '~/utils/relativeTime'

const props = defineProps<{
  /** The collection's name — the card's title. */
  collection?: string
  /** Declared field types, so cells and the filter read numbers / booleans as such. */
  schema?: Record<string, FieldType>
  rows: AppDataRow[]
  total: number
  page: number
  pageSize: number
  loading: boolean
  live: boolean
  /** The last read failed — shown in place of a misleading empty table. */
  error?: string | null
  sort: AppDataSort
  filter: AppDataFilter | null
  /** Data field names (from the schema, else from the rows). */
  fields: string[]
  canExport: boolean
  /** The row open in the inspector, highlighted in the table. */
  selectedId?: string | null
  /** Under an empty, unfiltered collection: where rows come from. Default: the backend. */
  emptyHint?: string
}>()

const emit = defineEmits<{
  'update:sort': [sort: AppDataSort]
  'update:filter': [filter: AppDataFilter | null]
  'update:page': [page: number]
  select: [row: AppDataRow]
  export: []
  refresh: []
}>()

const { t } = useI18n({ useScope: 'global' })
const now = useNowTick()

const filterField = ref(props.filter?.field ?? props.fields[0] ?? '')
const filterValue = ref(props.filter?.value ?? '')
watch(() => props.fields, (fields) => {
  if (!fields.includes(filterField.value)) filterField.value = fields[0] ?? ''
})
// The tab resets the filter on a collection switch — the inputs follow.
watch(() => props.filter, (next) => {
  if (!next) filterValue.value = ''
})

function applyFilter() {
  if (!filterField.value || filterValue.value === '') {
    emit('update:filter', null)
    return
  }
  emit('update:filter', { field: filterField.value, value: filterValue.value })
}

function clearFilter() {
  filterValue.value = ''
  emit('update:filter', null)
}

function toggleSort(field: string) {
  const dir = props.sort.field === field && props.sort.dir === 'asc' ? 'desc' : 'asc'
  emit('update:sort', { field, dir })
}

function jsonText(value: unknown): string {
  try {
    const s = JSON.stringify(value)
    return s.length > 80 ? `${s.slice(0, 77)}…` : s
  } catch {
    return String(value)
  }
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return jsonText(value)
}

/** One cell, drawn for what it holds: a check / cross for booleans, tabular digits for
 *  numbers, a dimmed dash for nothing, monospace for objects and arrays. */
function renderCell(value: unknown) {
  if (value === null || value === undefined) return h('span', { class: 'text-dimmed' }, '—')
  if (typeof value === 'boolean') {
    return h(resolveComponent('UIcon'), {
      name: value ? 'i-lucide-check' : 'i-lucide-x',
      class: value ? 'size-3.5 text-success' : 'size-3.5 text-dimmed',
      'aria-label': String(value)
    })
  }
  if (typeof value === 'number') return h('span', { class: 'font-mono text-xs tabular-nums' }, String(value))
  if (typeof value === 'object') {
    return h('span', { class: 'block max-w-[16rem] truncate font-mono text-[11px] text-muted', title: jsonText(value) }, jsonText(value))
  }
  const text = cellText(value)
  return h('span', { class: 'block max-w-[16rem] truncate text-xs', title: text }, text)
}

type Flat = Record<string, unknown> & { __row: AppDataRow }

const data = computed<Flat[]>(() =>
  props.rows.map((r) => ({ id: r.id, ...r.data, updated_at: r.updated_at, __row: r }))
)

function sortHeader(field: string, label: string, hint?: string, alignEnd = false) {
  return () => {
    const active = props.sort.field === field
    const icon = active
      ? (props.sort.dir === 'asc' ? 'i-lucide-arrow-up-narrow-wide' : 'i-lucide-arrow-down-wide-narrow')
      : 'i-lucide-arrow-up-down'
    return h('button', {
      type: 'button',
      class: [
        'group/sort flex items-center gap-1 font-medium',
        alignEnd ? 'ml-auto text-right' : 'text-left',
        active ? 'text-highlighted' : 'text-muted hover:text-highlighted'
      ],
      'data-sort': field,
      'aria-label': t('widget.app.data.sort'),
      onClick: () => toggleSort(field)
    }, [
      label,
      hint ? h('span', { class: 'font-normal text-[10px] text-dimmed' }, hint) : null,
      h(resolveComponent('UIcon'), { name: icon, class: active ? 'size-3 text-primary' : 'size-3 opacity-0 group-hover/sort:opacity-60' })
    ])
  }
}

const columns = computed<TableColumn<Flat>[]>(() => [
  {
    accessorKey: 'id',
    header: sortHeader('id', t('widget.app.data.id')),
    cell: ({ row }) => h('span', { class: 'font-mono text-[11px] text-dimmed', title: String(row.original.id) }, String(row.original.id).slice(0, 8)),
    enableSorting: false
  },
  ...props.fields.map((field): TableColumn<Flat> => ({
    accessorKey: field,
    header: sortHeader(field, field, props.schema?.[field], props.schema?.[field] === 'number'),
    cell: ({ row }) => renderCell(row.original[field]),
    enableSorting: false,
    meta: props.schema?.[field] === 'number' ? { class: { td: 'text-right', th: 'text-right' } } : undefined
  })),
  {
    accessorKey: 'updated_at',
    header: sortHeader('updated_at', t('widget.app.data.updatedAt')),
    cell: ({ row }) => {
      const at = String(row.original.updated_at)
      const d = new Date(at)
      return h('span', {
        class: 'whitespace-nowrap text-[11px] text-dimmed',
        title: Number.isNaN(d.getTime()) ? at : d.toLocaleString()
      }, formatRelativeTime(at, now.value, { now: t('widget.app.data.justNow') }))
    },
    enableSorting: false
  }
])

const tableMeta = computed(() => ({
  class: {
    tr: (row: { original: Flat }) => (row.original.__row.id === props.selectedId ? 'bg-primary/5' : '')
  }
}))

const pages = computed(() => Math.max(1, Math.ceil(props.total / props.pageSize)))
const rangeText = computed(() => {
  if (!props.total) return t('widget.app.data.rows', { n: 0 })
  const from = props.page * props.pageSize + 1
  const to = Math.min(props.total, from + props.rows.length - 1)
  return t('widget.app.data.range', { from, to: Math.max(from, to), total: props.total })
})

const fieldItems = computed(() => props.fields)

function onSelect(_e: Event, row: { original: Flat }) {
  emit('select', row.original.__row)
}
</script>

<template>
  <div class="app-data-table flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-default bg-default/60">
    <!-- Header: what you are looking at, and what you can do with it. -->
    <div class="flex min-h-9 flex-wrap items-center gap-x-2 gap-y-1 border-b border-default/70 px-2.5 py-1.5">
      <UIcon name="i-lucide-table-2" class="size-3.5 shrink-0 text-muted" />
      <span v-if="collection" class="min-w-0 truncate font-mono text-xs font-semibold text-highlighted">{{ collection }}</span>
      <span
        v-if="live"
        class="flex items-center gap-1 text-[10px] font-medium text-success"
        data-live
        :title="t('widget.app.data.liveHint')"
      >
        <span class="size-1.5 animate-pulse rounded-full bg-success" aria-hidden="true" />
        {{ t('widget.app.data.live') }}
      </span>
      <div class="ml-auto flex items-center gap-0.5">
        <UTooltip :text="t('widget.app.refresh')">
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            square
            icon="i-lucide-refresh-cw"
            :class="loading && 'app-refreshing'"
            :aria-label="t('widget.app.refresh')"
            @click="emit('refresh')"
          />
        </UTooltip>
        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          icon="i-lucide-download"
          :label="t('widget.app.data.export')"
          :disabled="!canExport || !total"
          @click="emit('export')"
        />
      </div>
    </div>

    <!-- One-field equality filter. -->
    <div class="app-data-filter flex flex-wrap items-center gap-1.5 border-b border-default/70 px-2.5 py-1.5">
      <UIcon name="i-lucide-list-filter" class="size-3.5 shrink-0 text-dimmed" />
      <USelect
        v-model="filterField"
        :items="fieldItems"
        size="xs"
        class="w-32"
        :aria-label="t('widget.app.data.filterField')"
        :disabled="!fields.length"
      />
      <span class="text-[11px] text-dimmed" aria-hidden="true">=</span>
      <UInput
        v-model="filterValue"
        size="xs"
        class="w-40 min-w-0"
        :placeholder="t('widget.app.data.filterValue')"
        :aria-label="t('widget.app.data.filterValue')"
        :disabled="!fields.length"
        @keydown.enter.prevent="applyFilter"
      />
      <UButton size="xs" color="neutral" variant="soft" :label="t('widget.app.data.apply')" :disabled="!fields.length" @click="applyFilter" />
      <UBadge
        v-if="filter"
        size="sm"
        color="primary"
        variant="subtle"
        class="app-data-active-filter max-w-48 gap-1 font-mono"
      >
        <span class="truncate">{{ filter.field }} = {{ filter.value }}</span>
        <button
          type="button"
          class="-mr-0.5 rounded-sm opacity-70 hover:opacity-100"
          :aria-label="t('widget.app.data.clearFilter')"
          @click="clearFilter"
        >
          <UIcon name="i-lucide-x" class="size-3" />
        </button>
      </UBadge>
    </div>

    <!-- A read that failed: say so where the rows would be. -->
    <div
      v-if="error"
      class="app-data-error mx-2.5 mt-2 flex items-start gap-2 rounded-md border border-error/30 bg-error/5 p-2"
      role="alert"
    >
      <UIcon name="i-lucide-triangle-alert" class="mt-0.5 size-3.5 shrink-0 text-error" />
      <div class="min-w-0 flex-1">
        <p class="text-xs font-medium text-error">{{ t('widget.app.data.loadFailed') }}</p>
        <p class="break-words font-mono text-[11px] text-error/80">{{ error }}</p>
      </div>
      <UButton
        size="xs"
        color="neutral"
        variant="soft"
        icon="i-lucide-rotate-ccw"
        :label="t('widget.app.retry')"
        :loading="loading"
        @click="emit('refresh')"
      />
    </div>

    <UTable
      :data="data"
      :columns="columns"
      :meta="tableMeta"
      :loading="loading"
      sticky
      class="min-h-0 flex-1"
      :ui="{ tr: 'cursor-pointer transition-colors hover:bg-elevated/60', td: 'py-1.5 px-2.5', th: 'py-1.5 px-2.5 text-[11px]' }"
      @select="onSelect"
    >
      <template #empty>
        <div class="flex flex-col items-center gap-1.5 py-6 text-center">
          <UIcon :name="filter ? 'i-lucide-search-x' : 'i-lucide-inbox'" class="size-5 text-dimmed" />
          <p class="text-xs text-muted">{{ filter ? t('widget.app.data.noMatches') : t('widget.app.data.empty') }}</p>
          <p v-if="!filter" class="text-[11px] text-dimmed">{{ emptyHint ?? t('widget.app.data.emptyHint') }}</p>
          <UButton
            v-else
            size="xs"
            color="neutral"
            variant="ghost"
            icon="i-lucide-x"
            :label="t('widget.app.data.clearFilter')"
            @click="clearFilter"
          />
        </div>
      </template>
    </UTable>

    <!-- Footer: where in the collection this page is. -->
    <div class="flex min-h-8 items-center gap-2 border-t border-default/70 px-2.5 py-1 text-[11px] text-dimmed">
      <span class="app-data-range tabular-nums">{{ rangeText }}</span>
      <div v-if="pages > 1" class="ml-auto flex items-center gap-1">
        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          square
          icon="i-lucide-chevron-left"
          :aria-label="t('widget.app.data.prev')"
          :disabled="page <= 0"
          @click="emit('update:page', page - 1)"
        />
        <span class="tabular-nums">{{ t('widget.app.data.page', { page: page + 1, pages }) }}</span>
        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          square
          icon="i-lucide-chevron-right"
          :aria-label="t('widget.app.data.next')"
          :disabled="page >= pages - 1"
          @click="emit('update:page', page + 1)"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
.app-refreshing :deep(.iconify),
.app-refreshing :deep(span[class*='i-lucide']) {
  animation: app-refresh-spin 0.8s linear infinite;
}

@keyframes app-refresh-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .app-refreshing :deep(.iconify),
  .app-refreshing :deep(span[class*='i-lucide']) {
    animation: none;
  }
}
</style>
