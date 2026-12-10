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

    <!-- A row of app icons, the way a home screen shows them: three tall lines per
         app took the top of the library. Its actions come with the pointer. -->
    <div v-if="open" class="flex gap-1 overflow-x-auto px-0.5 pb-0.5">
      <div
        v-for="row in rows"
        :key="row.id"
        class="group relative flex w-20 shrink-0 flex-col items-center gap-1 rounded-xl p-1.5 text-center transition-colors hover:bg-elevated"
      >
        <button
          type="button"
          class="relative rounded-[22%] focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
          :aria-label="t('library.apps.edit')"
          @click="edit(row)"
        >
          <img :src="row.icon" alt="" class="size-11 rounded-[22%] object-cover shadow-sm">
          <span
            v-if="placedIds.has(row.id)"
            class="absolute -bottom-0.5 -right-0.5 size-2.5 rounded-full bg-success ring-2 ring-default"
            :title="t('library.apps.onCanvas')"
          />
        </button>
        <p class="w-full truncate text-[11px] font-medium text-highlighted">{{ row.name }}</p>
        <div class="absolute right-0.5 top-0.5 flex flex-col gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100">
          <UButton
            v-if="!placedIds.has(row.id)"
            icon="i-lucide-plus"
            color="primary"
            variant="solid"
            size="3xs"
            square
            class="rounded-full"
            :aria-label="t('library.apps.addToCanvas')"
            @click="placeOwnWidget(row.id)"
          />
          <UButton
            icon="i-lucide-trash-2"
            color="error"
            variant="soft"
            size="3xs"
            square
            class="rounded-full"
            :aria-label="t('library.apps.remove')"
            @click="pendingRemove = row"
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
