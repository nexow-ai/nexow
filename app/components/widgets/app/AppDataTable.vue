<script setup lang="ts">
// A collection's rows: server-paged UTable with a one-field equality filter, a sortable
// column header, a live badge and CSV export. Presentational — the Data tab owns the
// query; this emits what the user asked for.
import { h } from 'vue'
import type { TableColumn } from '@nuxt/ui'
import type { AppDataFilter, AppDataRow, AppDataSort } from '~/composables/widgets/useWidgetAppData'

const props = defineProps<{
  rows: AppDataRow[]
  total: number
  page: number
  pageSize: number
  loading: boolean
  live: boolean
  sort: AppDataSort
  filter: AppDataFilter | null
  /** Data field names (from the schema, else from the rows). */
  fields: string[]
  canExport: boolean
}>()

const emit = defineEmits<{
  'update:sort': [sort: AppDataSort]
  'update:filter': [filter: AppDataFilter | null]
  'update:page': [page: number]
  select: [row: AppDataRow]
  export: []
}>()

const { t } = useI18n({ useScope: 'global' })

const filterField = ref(props.filter?.field ?? props.fields[0] ?? '')
const filterValue = ref(props.filter?.value ?? '')
watch(() => props.fields, (fields) => {
  if (!fields.includes(filterField.value)) filterField.value = fields[0] ?? ''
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

function cellText(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  try {
    const s = JSON.stringify(value)
    return s.length > 80 ? `${s.slice(0, 77)}…` : s
  } catch {
    return String(value)
  }
}

type Flat = Record<string, unknown> & { __row: AppDataRow }

const data = computed<Flat[]>(() =>
  props.rows.map((r) => ({ id: r.id, ...r.data, updated_at: r.updated_at, __row: r }))
)

function sortHeader(field: string, label: string) {
  return () => {
    const active = props.sort.field === field
    const icon = active
      ? (props.sort.dir === 'asc' ? 'i-lucide-arrow-up-narrow-wide' : 'i-lucide-arrow-down-wide-narrow')
      : 'i-lucide-arrow-up-down'
    return h('button', {
      type: 'button',
      class: 'flex items-center gap-1 text-left font-medium',
      'data-sort': field,
      'aria-label': t('widget.app.data.sort'),
      onClick: () => toggleSort(field)
    }, [label, h(resolveComponent('UIcon'), { name: icon, class: active ? 'size-3' : 'size-3 opacity-50' })])
  }
}

const columns = computed<TableColumn<Flat>[]>(() => [
  {
    accessorKey: 'id',
    header: sortHeader('id', t('widget.app.data.id')),
    cell: ({ row }) => h('span', { class: 'font-mono text-[11px] opacity-70' }, String(row.original.id).slice(0, 8)),
    enableSorting: false
  },
  ...props.fields.map((field): TableColumn<Flat> => ({
    accessorKey: field,
    header: sortHeader(field, field),
    cell: ({ row }) => h('span', { class: 'block max-w-[16rem] truncate text-xs', title: cellText(row.original[field]) }, cellText(row.original[field])),
    enableSorting: false
  })),
  {
    accessorKey: 'updated_at',
    header: sortHeader('updated_at', t('widget.app.data.updatedAt')),
    cell: ({ row }) => h('span', { class: 'text-[11px] text-dimmed whitespace-nowrap' }, new Date(String(row.original.updated_at)).toLocaleString()),
    enableSorting: false
  }
])

const pages = computed(() => Math.max(1, Math.ceil(props.total / props.pageSize)))

function onSelect(_e: Event, row: { original: Flat }) {
  emit('select', row.original.__row)
}
</script>

<template>
  <div class="app-data-table flex min-h-0 flex-1 flex-col gap-2">
    <div class="flex flex-wrap items-center gap-1.5">
      <USelect
        v-model="filterField"
        :items="fields"
        size="xs"
        class="w-32"
        :aria-label="t('widget.app.data.filterField')"
        :disabled="!fields.length"
      />
      <UInput
        v-model="filterValue"
        size="xs"
        class="w-36"
        :placeholder="t('widget.app.data.filterValue')"
        :aria-label="t('widget.app.data.filterValue')"
        :disabled="!fields.length"
        @keydown.enter.prevent="applyFilter"
      />
      <UButton size="xs" color="neutral" variant="soft" :label="t('widget.app.data.apply')" :disabled="!fields.length" @click="applyFilter" />
      <UButton
        v-if="filter"
        size="xs"
        color="neutral"
        variant="ghost"
        icon="i-lucide-x"
        :aria-label="t('widget.app.data.clearFilter')"
        @click="clearFilter"
      />
      <div class="ml-auto flex items-center gap-1.5">
        <UBadge
          v-if="live"
          size="sm"
          color="success"
          variant="subtle"
          icon="i-lucide-radio"
          :label="t('widget.app.data.live')"
          data-live
        />
        <span class="text-[11px] text-dimmed">{{ t('widget.app.data.rows', { n: total }) }}</span>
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

    <UTable
      :data="data"
      :columns="columns"
      :loading="loading"
      :empty="t('widget.app.data.empty')"
      sticky
      class="min-h-0 flex-1"
      :ui="{ tr: 'cursor-pointer', td: 'py-1 px-2', th: 'py-1 px-2 text-[11px]' }"
      @select="onSelect"
    />

    <div v-if="pages > 1" class="flex items-center justify-end gap-1 text-[11px] text-dimmed">
      <UButton
        size="xs"
        color="neutral"
        variant="ghost"
        icon="i-lucide-chevron-left"
        :aria-label="t('widget.app.data.prev')"
        :disabled="page <= 0"
        @click="emit('update:page', page - 1)"
      />
      <span>{{ t('widget.app.data.page', { page: page + 1, pages }) }}</span>
      <UButton
        size="xs"
        color="neutral"
        variant="ghost"
        icon="i-lucide-chevron-right"
        :aria-label="t('widget.app.data.next')"
        :disabled="page >= pages - 1"
        @click="emit('update:page', page + 1)"
      />
    </div>
  </div>
</template>
