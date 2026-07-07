<script setup lang="ts">
// The Widgets tab of the library panel: every on-canvas widget grouped by title
// ("On canvas") plus the persisted widget library ("Saved widgets"). Reads the
// shared stores directly; the parent only loads them when the panel opens.
import type { LibraryEntry } from '~/widgets/db'

const {
  activeId,
  deployFromLibrary,
  updateWidget,
  highlightWidgetId,
  focusWidget,
  dashboards
} = useDashboards()
const { library, renameLibrary, removeFromLibrary } = useWidgetLibrary()
const { startDrag, endLibraryDrag } = useWidgetDnD()
const { t } = useI18n()

interface WidgetInstance {
  dashboardId: string
  dashboardName: string
  widgetId: string
}
interface WidgetGroup {
  title: string
  instances: WidgetInstance[]
}

// Group every on-canvas widget by title so a widget that lives on more than one
// screen shows as a single row whose subtitle lists all the screens it's on.
// Grouped widgets are excluded — they show under the Groups tab via their group.
const openGroups = computed<WidgetGroup[]>(() => {
  const groups = new Map<string, WidgetGroup>()
  for (const d of dashboards.value) {
    for (const w of d.widgets) {
      if (w.groupId) continue
      let g = groups.get(w.title)
      if (!g) {
        g = { title: w.title, instances: [] }
        groups.set(w.title, g)
      }
      g.instances.push({ dashboardId: d.id, dashboardName: d.name, widgetId: w.id })
    }
  }
  return [...groups.values()]
})

const openCount = computed(() => openGroups.value.length)

/** Distinct screen names a widget group spans, for the row subtitle. */
function groupScreens(g: WidgetGroup): string {
  return [...new Set(g.instances.map((i) => i.dashboardName))].join(', ')
}

/** Cycle the locate target to the next screen the widget is on. */
function locateGroup(g: WidgetGroup) {
  const current = g.instances.findIndex((i) => i.dashboardId === activeId.value)
  const next = g.instances[(current + 1) % g.instances.length]
  if (next) focusWidget(next.dashboardId, next.widgetId)
}

/** Renaming a grouped widget renames every copy so they stay grouped. */
function renameGroup(g: WidgetGroup, title: string) {
  for (const i of g.instances) updateWidget(i.dashboardId, i.widgetId, { title })
}

/** Highlight the copy on the active screen if present, else the first one. */
function highlightGroup(g: WidgetGroup) {
  const onActive = g.instances.find((i) => i.dashboardId === activeId.value)
  highlightWidgetId.value = (onActive ?? g.instances[0])?.widgetId ?? null
}

// Confirm before permanently deleting saved library entries.
const pendingDelete = ref<LibraryEntry | null>(null)
async function confirmDelete() {
  if (pendingDelete.value) await removeFromLibrary(pendingDelete.value.id)
}
</script>

<template>
  <div class="px-1 pb-1.5 pt-1 text-xs font-medium text-muted">{{ $t('library.onCanvas', { count: openCount }) }}</div>
  <p v-if="!openCount" class="px-1 pb-3 text-[11px] text-dimmed">{{ $t('library.noWidgetsOnScreen') }}</p>
  <div v-else class="flex flex-col gap-1">
    <LibraryRow
      v-for="g in openGroups"
      :key="g.title"
      :title="g.title"
      :subtitle="groupScreens(g)"
      @rename="renameGroup(g, $event)"
      @dragstart="startDrag($event, 'open', g.instances[0]!.widgetId, g.title)"
      @dragend="endLibraryDrag"
      @mouseenter="highlightGroup(g)"
      @mouseleave="highlightWidgetId = null"
    >
      <template #actions>
        <UButton
          :icon="g.instances.length > 1 ? 'i-lucide-locate-fixed' : 'i-lucide-crosshair'"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          class="opacity-0 transition-opacity group-hover:opacity-100"
          :aria-label="g.instances.length > 1 ? $t('library.cycleScreens') : $t('library.locateWidget')"
          @click="locateGroup(g)"
        />
      </template>
    </LibraryRow>
  </div>

  <div class="px-1 pb-1.5 pt-3 text-xs font-medium text-muted">{{ $t('library.savedWidgets', { count: library.length }) }}</div>
  <p v-if="!library.length" class="px-1 text-[11px] text-dimmed">
    {{ $t('library.savedWidgetsEmpty') }}
  </p>
  <div v-else class="flex flex-col gap-1">
    <LibraryRow
      v-for="entry in library"
      :key="entry.id"
      :title="entry.title"
      :subtitle="$t('library.versionCount', { count: entry.versions.length }, entry.versions.length)"
      @rename="renameLibrary(entry.id, $event)"
      @dragstart="startDrag($event, 'library', entry.id, entry.title)"
      @dragend="endLibraryDrag"
    >
      <template #actions>
        <UButton
          icon="i-lucide-trash-2"
          color="error"
          variant="ghost"
          size="xs"
          square
          class="opacity-0 transition-opacity group-hover:opacity-100"
          :aria-label="$t('library.deleteSavedWidget')"
          @click="pendingDelete = entry"
        />
        <UButton
          icon="i-lucide-plus"
          color="neutral"
          variant="soft"
          size="xs"
          square
          :aria-label="$t('library.addCopyToCanvas')"
          @click="deployFromLibrary(entry)"
        />
      </template>
    </LibraryRow>
  </div>

  <UiConfirmModal
    :open="!!pendingDelete"
    :title="$t('library.deleteSavedWidgetTitle')"
    :description="pendingDelete
      ? $t('library.deleteSavedWidgetDesc', { title: pendingDelete.title })
      : ''"
    :confirm-label="$t('library.delete')"
    @update:open="(v) => { if (!v) pendingDelete = null }"
    @confirm="confirmDelete"
  />
</template>
