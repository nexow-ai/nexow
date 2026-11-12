<script setup lang="ts">
// The Data tab — an app's collections, read live from widget_app_rows.
//
// Which deployment's rows: the one this copy resolves to (useWidgetApp's target). The
// deployer sees everything; anyone else sees what RLS lets through. Edits and deletes
// are the deployer's alone and go through the data route, never a direct write.
//
// Every state says what it is: the record still loading (skeleton), the deployment status
// that failed to read (error + Retry — it used to fall through to an empty table), no
// collections declared, not deployed (with the way to the Backend tab), and the table.
import type { WidgetFile } from '~/widgets/files'
import type { WidgetLineage } from '~/widgets/lineage'
import { appManifestOf } from '~/widgets/apps/tree'
import { useWidgetApp } from '~/composables/widgets/useWidgetApp'
import { useWidgetEditorTab } from '~/composables/widgets/useWidgetEditorTab'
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
const editorTabs = useWidgetEditorTab()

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

/** The tree / lineage are still being read, or the first status read is in flight. */
const booting = computed(() =>
  !props.files.length || !props.lineageId || (!app.loaded.value && !app.error.value)
)
/** The deployment status could not be read at all — nothing below it is known. */
const statusFailed = computed(() => !app.loaded.value && !!app.error.value)

const READ_ICONS: Record<string, string> = {
  backend: 'i-lucide-lock',
  members: 'i-lucide-users',
  public: 'i-lucide-globe'
}
function readIcon(read: string): string {
  return READ_ICONS[read] ?? 'i-lucide-eye'
}
function readText(read: string): string {
  return read === 'backend' || read === 'members' || read === 'public' ? t(`widget.app.data.readBy.${read}`) : read
}

function refresh() {
  void data.refetch()
}

function openBackend() {
  editorTabs.set(props.widgetId, 'backend')
}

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
  <div class="app-data-tab flex h-full min-h-0 flex-col gap-2 p-2.5 text-sm">
    <!-- First frames: the record / status are still on their way. -->
    <div v-if="booting" class="app-data-layout flex min-h-0 flex-1 gap-2" :aria-label="t('widget.app.loading')" aria-busy="true">
      <div class="app-data-collections flex shrink-0 flex-col gap-1.5 rounded-lg border border-default p-2">
        <USkeleton v-for="n in 3" :key="n" class="h-6 w-full" />
      </div>
      <div class="flex min-w-0 flex-1 flex-col gap-2 rounded-lg border border-default p-2">
        <USkeleton class="h-5 w-40" />
        <USkeleton v-for="n in 5" :key="n" class="h-6 w-full" />
      </div>
    </div>

    <WidgetsAppEmptyState
      v-else-if="statusFailed"
      icon="i-lucide-cloud-alert"
      tone="error"
      :title="t('widget.app.loadFailed')"
      :description="app.error.value"
    >
      <UButton size="xs" color="neutral" variant="soft" icon="i-lucide-rotate-ccw" :label="t('widget.app.retry')" :loading="app.loading.value" @click="app.retry()" />
    </WidgetsAppEmptyState>

    <WidgetsAppEmptyState
      v-else-if="!data.collections.value.length"
      icon="i-lucide-database"
      :title="t('widget.app.data.noCollectionsTitle')"
      :description="t('widget.app.data.noCollections')"
    />

    <WidgetsAppEmptyState
      v-else-if="!app.deploymentId.value"
      icon="i-lucide-rocket"
      :title="t('widget.app.data.notDeployedTitle')"
      :description="t('widget.app.data.notDeployed')"
    >
      <UButton size="xs" color="primary" variant="soft" icon="i-lucide-server" :label="t('widget.app.openBackend')" @click="openBackend" />
    </WidgetsAppEmptyState>

    <div v-else class="app-data-layout flex min-h-0 flex-1 gap-2">
      <nav
        class="app-data-collections flex shrink-0 flex-col gap-0.5 overflow-y-auto rounded-lg border border-default bg-default/60 p-1"
        :aria-label="t('widget.app.data.collections')"
      >
        <p class="app-data-collections-title px-2 pb-0.5 pt-1 text-[10px] font-semibold uppercase tracking-wide text-dimmed">
          {{ t('widget.app.data.collections') }}
        </p>
        <button
          v-for="c in data.collections.value"
          :key="c.name"
          type="button"
          class="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors"
          :class="c.name === selected ? 'bg-primary/10 text-primary' : 'text-muted hover:bg-elevated hover:text-highlighted'"
          :aria-pressed="c.name === selected"
          :data-collection="c.name"
          :title="readText(c.read)"
          @click="selected = c.name"
        >
          <UIcon name="i-lucide-table-2" class="size-3.5 shrink-0" />
          <span class="min-w-0 flex-1 truncate font-mono">{{ c.name }}</span>
          <span
            v-if="data.counts.value[c.name] !== undefined"
            class="rounded-full px-1.5 text-[10px] tabular-nums"
            :class="c.name === selected ? 'bg-primary/15' : 'bg-elevated text-dimmed'"
          >{{ data.counts.value[c.name] }}</span>
        </button>
        <p v-if="current" class="app-data-read mt-auto flex items-center gap-1 border-t border-default/70 px-2 pb-1 pt-1.5 text-[10px] text-dimmed">
          <UIcon :name="readIcon(current.read)" class="size-3 shrink-0" />
          <span class="truncate">{{ readText(current.read) }}</span>
        </p>
      </nav>

      <WidgetsAppDataTable
        v-if="selected"
        :collection="selected"
        :schema="current?.schema ?? {}"
        :rows="data.rows.value"
        :total="data.total.value"
        :page="page"
        :page-size="DATA_PAGE_SIZE"
        :loading="data.loading.value"
        :live="data.live.value"
        :error="data.error.value"
        :sort="sort"
        :filter="filter"
        :fields="fields"
        :can-export="true"
        :selected-id="inspectorOpen ? inspecting?.id ?? null : null"
        @update:sort="onSort"
        @update:filter="onFilter"
        @update:page="(p: number) => { page = p }"
        @select="openRow"
        @export="onExport"
        @refresh="refresh"
      />
    </div>

    <WidgetsAppRowInspector
      :open="inspectorOpen"
      :row="inspecting"
      :collection="selected"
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
  width: 10rem;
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
    align-items: center;
  }

  .app-data-collections-title,
  .app-data-read {
    display: none;
  }
}
</style>
