<script setup lang="ts">
// Every widget installed as an app, as a section at the top of the Library tab. Some
// are on a screen, and some aren't: closing a widget keeps its app running, so this is
// the only place those can be found again. It was the widgets panel's Apps tab until
// that slot went to the Marketplace (2026-12-06). Nothing shows when no app is installed.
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
const pendingRemove = ref<AppRow | null>(null)
const open = usePersistedBooleanState('nexow-library-apps-open', true)
const placedIds = computed(() => new Set(dashboards.value.flatMap((d) => d.widgets.map((w) => w.id))))

async function load(): Promise<void> {
  const ids = await getAllWidgetIds().catch(() => [] as string[])
  const records = await Promise.all(ids.map((id) => getWidgetRecord(id).catch(() => undefined)))
  rows.value = records.flatMap((record, index): AppRow[] => {
    const pwa = parseWidgetPwa(record?.pwa)
    return record && pwa ? [{ id: ids[index]!, record, name: pwa.name, icon: pwa.icons.any192 }] : []
  }).sort((a, b) => a.name.localeCompare(b.name))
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
  <section v-if="rows.length" class="flex shrink-0 flex-col border-b border-default pb-2 mb-2">
    <button
      type="button"
      class="flex h-7 items-center gap-1 rounded-md px-1 text-left transition-colors hover:bg-elevated/50"
      :aria-expanded="open"
      @click="open = !open"
    >
      <UIcon
        name="i-lucide-chevron-down"
        class="size-3 shrink-0 text-dimmed transition-transform duration-300"
        :class="open ? 'rotate-0' : '-rotate-90'"
      />
      <span class="text-[10px] font-semibold uppercase tracking-wide text-dimmed">{{ t('library.apps.title') }}</span>
      <span class="text-[10px] text-dimmed">· {{ rows.length }}</span>
    </button>

    <div v-if="open" class="flex max-h-48 flex-col gap-1 overflow-y-auto">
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
  </section>
</template>
