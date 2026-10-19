<script setup lang="ts">
// The Data tab — an app's collections, read live from widget_app_rows.
//
// Which deployment's rows: the one this copy resolves to (useWidgetApp's target). The
// deployer sees everything; anyone else sees what RLS lets through. Edits and deletes
// are the deployer's alone and go through the data route, never a direct write.
import type { WidgetFile } from '~/widgets/files'
import type { WidgetLineage } from '~/widgets/lineage'
import { appManifestOf } from '~/widgets/apps/tree'
import { useWidgetApp } from '~/composables/widgets/useWidgetApp'
import {
  DATA_PAGE_SIZE,
  useWidgetAppData,
  type AppDataFilter,
  type AppDataRow,
  type AppDataSort
} from '~/composables/widgets/useWidgetAppData'

const props = defineProps<{
  widgetId: string
  files: WidgetFile[]
  lineageId?: string
  lineage?: WidgetLineage
}>()

const { t } = useI18n({ useScope: 'global' })

const manifest = computed(() => {
  const v = appManifestOf(props.files)
  return v?.ok ? v.manifest : null
})

// The deployment resolver only: no channel of its own, the rows channel below is the
// live one for this tab.
const app = useWidgetApp(() => props.widgetId, () => props.lineageId, { live: false })
const data = useWidgetAppData(() => app.deploymentId.value, () => manifest.value, () => props.lineageId)

const selected = ref<string | null>(null)
const page = ref(0)
const sort = ref<AppDataSort>({ field: 'updated_at', dir: 'desc' })
const filter = ref<AppDataFilter | null>(null)
const inspecting = ref<AppDataRow | null>(null)
const inspectorOpen = ref(false)
const writing = ref(false)

const canEdit = computed(() => !!app.own.value && app.deploymentId.value === app.own.value.id)

const current = computed(() => data.collections.value.find((c) => c.name === selected.value) ?? null)

/** Column set: the schema when declared, else the union of keys on the page. */
const fields = computed(() => {
  const schema = current.value?.schema ?? {}
  const keys = Object.keys(schema)
  if (keys.length) return keys
  const seen = new Set<string>()
  for (const r of data.rows.value) for (const k of Object.keys(r.data ?? {})) seen.add(k)
  return [...seen]
})

async function run() {
  if (!selected.value) return
  await data.query({ collection: selected.value, where: filter.value, sort: sort.value, page: page.value, pageSize: DATA_PAGE_SIZE })
}

watch(data.collections, (list) => {
  if (!selected.value && list.length) selected.value = list[0]!.name
  else if (selected.value && !list.some((c) => c.name === selected.value)) selected.value = list[0]?.name ?? null
}, { immediate: true })

// Immediate: the collections watcher above already picked the first collection
// during setup, before this watcher existed to see it change.
watch([selected, () => app.deploymentId.value], () => {
  page.value = 0
  filter.value = null
  void run()
  void data.loadCounts()
}, { immediate: true })

watch([page, sort, filter], () => { void run() })

onMounted(() => { void app.load() })

function onSort(next: AppDataSort) {
  sort.value = next
  page.value = 0
}

function onFilter(next: AppDataFilter | null) {
  filter.value = next
  page.value = 0
}

function openRow(row: AppDataRow) {
  inspecting.value = row
  inspectorOpen.value = true
}

async function onSave(payload: Record<string, unknown>) {
  if (!selected.value || !inspecting.value) return
  writing.value = true
  try {
    const ok = await data.updateRow(selected.value, inspecting.value.id, payload)
    if (ok) inspectorOpen.value = false
  } finally {
    writing.value = false
  }
}

async function onDelete() {
  if (!selected.value || !inspecting.value) return
  writing.value = true
  try {
    const ok = await data.deleteRow(selected.value, inspecting.value.id)
    if (ok) inspectorOpen.value = false
  } finally {
    writing.value = false
  }
}

async function onExport() {
  if (!selected.value) return
  const csv = await data.exportCsv(selected.value, { where: filter.value, sort: sort.value })
  if (!csv) return
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${manifest.value?.slug ?? 'app'}-${selected.value}.csv`
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
</script>

<template>
  <div class="app-data-tab flex h-full min-h-0 flex-col gap-2 p-2 text-sm">
    <p v-if="!data.collections.value.length" class="text-[11px] text-muted">{{ t('widget.app.data.noCollections') }}</p>
    <p v-else-if="!app.deploymentId.value && app.loaded.value" class="text-[11px] text-muted">{{ t('widget.app.data.notDeployed') }}</p>
    <div v-else class="app-data-layout flex min-h-0 flex-1 gap-2">
      <nav class="app-data-collections flex shrink-0 flex-col gap-0.5" :aria-label="t('widget.app.data.collections')">
        <button
          v-for="c in data.collections.value"
          :key="c.name"
          type="button"
          class="flex items-center gap-2 rounded px-2 py-1 text-left text-xs hover:bg-elevated"
          :class="c.name === selected ? 'bg-elevated text-highlighted' : 'text-muted'"
          :aria-pressed="c.name === selected"
          :data-collection="c.name"
          @click="selected = c.name"
        >
          <UIcon name="i-lucide-table" class="size-3 shrink-0" />
          <span class="min-w-0 flex-1 truncate font-mono">{{ c.name }}</span>
          <span class="text-[10px] text-dimmed">{{ data.counts.value[c.name] ?? '' }}</span>
        </button>
        <p v-if="current" class="mt-1 px-2 text-[10px] text-dimmed">{{ t('widget.app.data.readAccess', { read: current.read }) }}</p>
      </nav>

      <WidgetsAppDataTable
        v-if="selected"
        :rows="data.rows.value"
        :total="data.total.value"
        :page="page"
        :page-size="DATA_PAGE_SIZE"
        :loading="data.loading.value"
        :live="data.live.value"
        :sort="sort"
        :filter="filter"
        :fields="fields"
        :can-export="true"
        @update:sort="onSort"
        @update:filter="onFilter"
        @update:page="(p: number) => { page = p }"
        @select="openRow"
        @export="onExport"
      />
    </div>
    <p v-if="data.error.value" class="truncate font-mono text-[11px] text-error" :title="data.error.value">{{ data.error.value }}</p>

    <WidgetsAppRowInspector
      :open="inspectorOpen"
      :row="inspecting"
      :can-edit="canEdit"
      :busy="writing"
      @update:open="(v: boolean) => { inspectorOpen = v }"
      @save="onSave"
      @delete="onDelete"
    />
  </div>
</template>

<style scoped>
.app-data-collections {
  width: 9rem;
}

/* In a narrow box the collection list goes above the table rather than beside it. */
@container widget-panel (max-width: 28rem) {
  .app-data-layout {
    flex-direction: column;
  }

  .app-data-collections {
    width: auto;
    flex-direction: row;
    flex-wrap: wrap;
  }
}
</style>
