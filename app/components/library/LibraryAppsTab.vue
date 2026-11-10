<script setup lang="ts">
// Every widget installed as an app. Some are on a screen, and some aren't: closing a widget
// keeps its app running, so this is the only place those can be found again.
import { deleteWidgetRecord, getAllWidgetIds, getWidgetRecord, setWidgetPwa, type WidgetRecord } from '~/widgets/db'
import { parseWidgetPwa } from '~/widgets/pwa/identity'

const { t } = useI18n({ useScope: 'global' })
const widgetInstall = useWidgetInstall()
const { dashboards, placeOwnWidget } = useDashboards()

interface AppRow {
  id: string
  record: WidgetRecord
  name: string
  icon: string
}

const rows = shallowRef<AppRow[]>([])
const loaded = ref(false)
const pendingRemove = ref<AppRow | null>(null)
const placedIds = computed(() => new Set(dashboards.value.flatMap((d) => d.widgets.map((w) => w.id))))

async function load(): Promise<void> {
  const ids = await getAllWidgetIds().catch(() => [] as string[])
  const records = await Promise.all(ids.map((id) => getWidgetRecord(id).catch(() => undefined)))
  rows.value = records.flatMap((record, index): AppRow[] => {
    const pwa = parseWidgetPwa(record?.pwa)
    return record && pwa ? [{ id: ids[index]!, record, name: pwa.name, icon: pwa.icons.any192 }] : []
  }).sort((a, b) => a.name.localeCompare(b.name))
  loaded.value = true
}
onMounted(load)
// Coming back from the sheet is what changes this list.
watch(widgetInstall.target, (next, previous) => {
  if (previous && !next) void load()
})

function edit(row: AppRow): void {
  widgetInstall.start({ widgetId: row.id, title: row.name })
}

async function confirmRemove(): Promise<void> {
  const row = pendingRemove.value
  pendingRemove.value = null
  if (!row) return
  // On a screen it's still a widget, and only stops being an app. Off every screen, the record
  // existed only for the app, and closing it already put a copy in the Library.
  if (placedIds.value.has(row.id)) await setWidgetPwa(row.id, null)
  else await deleteWidgetRecord(row.id)
  await load()
}
</script>

<template>
  <div class="flex flex-col gap-1">
    <div v-if="loaded && !rows.length" class="flex flex-col items-center gap-2 px-4 py-10 text-center">
      <UIcon name="i-lucide-monitor-smartphone" class="size-7 text-muted" />
      <p class="text-sm font-medium text-highlighted">{{ t('library.apps.empty') }}</p>
      <p class="text-xs text-muted">{{ t('library.apps.emptyBody') }}</p>
    </div>

    <div v-for="row in rows" :key="row.id" class="group flex items-center gap-2.5 rounded-lg p-1.5 transition-colors hover:bg-elevated">
      <img :src="row.icon" alt="" class="size-9 shrink-0 rounded-[22%] object-cover">
      <div class="min-w-0 flex-1">
        <p class="truncate text-sm font-medium text-highlighted">{{ row.name }}</p>
        <p class="text-xs text-muted">{{ placedIds.has(row.id) ? t('library.apps.onCanvas') : t('library.apps.offCanvas') }}</p>
      </div>
      <div class="flex shrink-0 items-center gap-0.5">
        <UButton
          icon="i-lucide-trash-2"
          color="error"
          variant="ghost"
          size="3xs"
          square
          class="opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"
          :aria-label="t('library.apps.remove')"
          @click="pendingRemove = row"
        />
        <UButton
          v-if="!placedIds.has(row.id)"
          icon="i-lucide-plus"
          color="neutral"
          variant="ghost"
          size="3xs"
          square
          :aria-label="t('library.apps.addToCanvas')"
          @click="placeOwnWidget(row.id)"
        />
        <UButton
          icon="i-lucide-pencil"
          color="neutral"
          variant="soft"
          size="3xs"
          square
          :aria-label="t('library.apps.edit')"
          @click="edit(row)"
        />
      </div>
    </div>

    <UiConfirmModal
      :open="!!pendingRemove"
      :title="t('library.apps.removeTitle')"
      :description="pendingRemove ? t('library.apps.removeBody', { title: pendingRemove.name }) : ''"
      :confirm-label="t('library.apps.removeConfirm')"
      confirm-color="error"
      @update:open="(value: boolean) => { if (!value) pendingRemove = null }"
      @confirm="confirmRemove"
    />
  </div>
</template>
