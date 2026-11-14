<script setup lang="ts">
// The Data tab of a widget WITHOUT a backend: what its Public API has stored.
//
// A records.put endpoint (a waitlist, a guestbook, a leaderboard) writes rows into
// widget_api_records, which only the widget's author may read. This is where the author
// sees them, fixes one by hand, deletes spam, and exports a CSV. It reuses the app Data
// tab's table and inspector over useWidgetApiRecords, so both Data tabs look and behave
// alike; there is no live channel here, so Refresh re-reads.
//
// The collections listed are the ones the spec's records steps name, plus any that still
// hold rows after the spec stopped naming them (the route samples for those).
import type { WidgetApiSpec } from '~/widgets/apiSpec'
import { specCollections } from '~/widgets/apiSpec'
import { useWidgetApiRecords } from '~/composables/widgets/useWidgetApiRecords'
import { useWidgetEditorTab } from '~/composables/widgets/useWidgetEditorTab'
import {
  DATA_PAGE_SIZE,
  type AppDataFilter,
  type AppDataRow,
  type AppDataSort
} from '~/composables/widgets/useWidgetAppData'

const props = defineProps<{
  widgetId: string
  lineageId?: string
  /** The widget record's declarative spec (WidgetRecord.api). */
  spec?: WidgetApiSpec | null
}>()

const { t } = useI18n({ useScope: 'global' })
const editorTabs = useWidgetEditorTab()

const declared = computed(() => specCollections(props.spec))
const data = useWidgetApiRecords(() => props.lineageId, () => declared.value)

const selected = ref<string | null>(null)
const page = ref(0)
const sort = ref<AppDataSort>({ field: 'updated_at', dir: 'desc' })
const filter = ref<AppDataFilter | null>(null)
const inspecting = ref<AppDataRow | null>(null)
const inspectorOpen = ref(false)
const writing = ref(false)

const current = computed(() => data.collections.value.find((c) => c.name === selected.value) ?? null)

/** No lineage yet, or the first collections read has not answered. */
const booting = computed(() => !props.lineageId || (data.state.value === 'unknown' && !data.loadError.value))

/** Column set: the union of keys on the page (records carry no schema). */
const fields = computed(() => {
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

watch(selected, () => {
  page.value = 0
  filter.value = null
  void run()
})

watch([page, sort, filter], () => { void run() })

// The lineage arrives after mount (the record is read from IndexedDB), and a new spec can
// name a new collection: either is a reason to ask again.
watch([() => props.lineageId, () => declared.value.join(',')], () => { void data.load() }, { immediate: true })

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
    if (await data.updateRow(selected.value, inspecting.value.id, payload)) inspectorOpen.value = false
  } finally {
    writing.value = false
  }
}

async function onDelete() {
  if (!selected.value || !inspecting.value) return
  writing.value = true
  try {
    if (await data.deleteRow(selected.value, inspecting.value.id)) inspectorOpen.value = false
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
  a.download = `${selected.value}.csv`
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function openBackend() {
  editorTabs.set(props.widgetId, 'backend')
}

/** A put refused because the widget is full reads as a sentence, not a code. */
const tableError = computed(() => data.error.value === 'full' ? t('widget.apiData.full') : data.error.value)
</script>

<template>
  <div class="api-records-tab flex h-full min-h-0 flex-col gap-2 p-2.5 text-sm">
    <div v-if="booting" class="api-records-layout flex min-h-0 flex-1 gap-2" :aria-label="t('widget.app.loading')" aria-busy="true">
      <div class="api-records-collections flex shrink-0 flex-col gap-1.5 rounded-lg border border-default p-2">
        <USkeleton v-for="n in 3" :key="n" class="h-6 w-full" />
      </div>
      <div class="flex min-w-0 flex-1 flex-col gap-2 rounded-lg border border-default p-2">
        <USkeleton class="h-5 w-40" />
        <USkeleton v-for="n in 5" :key="n" class="h-6 w-full" />
      </div>
    </div>

    <WidgetsAppEmptyState
      v-else-if="data.loadError.value"
      icon="i-lucide-cloud-alert"
      tone="error"
      :title="t('widget.apiData.loadFailed')"
      :description="data.loadError.value"
    >
      <UButton size="xs" color="neutral" variant="soft" icon="i-lucide-rotate-ccw" :label="t('widget.app.retry')" :loading="data.loadingCollections.value" @click="data.load()" />
    </WidgetsAppEmptyState>

    <WidgetsAppEmptyState
      v-else-if="data.state.value === 'forbidden'"
      icon="i-lucide-lock"
      :title="t('widget.apiData.forbiddenTitle')"
      :description="t('widget.apiData.forbidden')"
    />

    <WidgetsAppEmptyState
      v-else-if="data.state.value === 'unpublished'"
      icon="i-lucide-webhook"
      :title="t('widget.apiData.unpublishedTitle')"
      :description="t('widget.apiData.unpublished')"
    >
      <UButton size="xs" color="primary" variant="soft" icon="i-lucide-server" :label="t('widget.app.openBackend')" @click="openBackend" />
    </WidgetsAppEmptyState>

    <WidgetsAppEmptyState
      v-else-if="!data.collections.value.length"
      icon="i-lucide-database"
      :title="t('widget.app.data.noCollectionsTitle')"
      :description="t('widget.apiData.noCollections')"
    />

    <div v-else class="api-records-layout flex min-h-0 flex-1 gap-2">
      <nav
        class="api-records-collections flex shrink-0 flex-col gap-0.5 overflow-y-auto rounded-lg border border-default bg-default/60 p-1"
        :aria-label="t('widget.app.data.collections')"
      >
        <p class="api-records-collections-title px-2 pb-0.5 pt-1 text-[10px] font-semibold uppercase tracking-wide text-dimmed">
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
        <p class="api-records-read mt-auto flex items-center gap-1 border-t border-default/70 px-2 pb-1 pt-1.5 text-[10px] text-dimmed">
          <UIcon name="i-lucide-lock" class="size-3 shrink-0" />
          <span class="truncate">{{ t('widget.apiData.onlyYou') }}</span>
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
        :live="false"
        :error="tableError"
        :sort="sort"
        :filter="filter"
        :fields="fields"
        :can-export="true"
        :selected-id="inspectorOpen ? inspecting?.id ?? null : null"
        :empty-hint="t('widget.apiData.emptyHint')"
        @update:sort="onSort"
        @update:filter="onFilter"
        @update:page="(p: number) => { page = p }"
        @select="openRow"
        @export="onExport"
        @refresh="data.refetch()"
      />
    </div>

    <WidgetsAppRowInspector
      :open="inspectorOpen"
      :row="inspecting"
      :collection="selected"
      :can-edit="data.state.value === 'ok'"
      :busy="writing"
      :delete-description="t('widget.apiData.deleteDescription')"
      @update:open="(v: boolean) => { inspectorOpen = v }"
      @save="onSave"
      @delete="onDelete"
    />
  </div>
</template>

<style scoped>
.api-records-collections {
  width: 10rem;
}

/* In a narrow box the collection list goes above the table rather than beside it. */
@container widget-panel (max-width: 28rem) {
  .api-records-layout {
    flex-direction: column;
  }

  .api-records-collections {
    width: auto;
    flex-direction: row;
    flex-wrap: wrap;
    align-items: center;
  }

  .api-records-collections-title,
  .api-records-read {
    display: none;
  }
}
</style>
