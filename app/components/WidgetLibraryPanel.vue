<script setup lang="ts">
import type { LibraryEntry } from '~/utils/widgetDb'

const {
  dashboards,
  activeId,
  deployFromLibrary,
  updateWidget,
  highlightWidgetId,
  focusWidget
} = useDashboards()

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
const openGroups = computed<WidgetGroup[]>(() => {
  const groups = new Map<string, WidgetGroup>()
  for (const d of dashboards.value) {
    for (const w of d.widgets) {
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

const {
  library,
  libraryOpen,
  loadLibrary,
  renameLibrary,
  removeFromLibrary
} = useWidgetLibrary()

const { startDrag } = useWidgetDnD()

// Refresh the persisted library whenever the panel is opened.
watch(libraryOpen, (v) => {
  if (v) void loadLibrary()
})

// Distinct on-canvas widgets, for the section count + empty state.
const openCount = computed(() => openGroups.value.length)

// Confirm before permanently deleting a saved widget.
const pendingDelete = ref<LibraryEntry | null>(null)

async function confirmDelete() {
  if (pendingDelete.value) await removeFromLibrary(pendingDelete.value.id)
}
</script>

<template>
  <!-- In-flow column: animates its width so the rest of the app reflows. The
       inner wrapper keeps a fixed width so content clips rather than squishing
       during the open/close animation. -->
  <aside
    class="h-full shrink-0 overflow-hidden bg-default transition-[width] duration-200 ease-out"
    :class="libraryOpen ? 'w-80 border-l border-default' : 'w-0'"
  >
    <div class="flex h-full w-80 flex-col">
      <header class="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-default px-3">
        <div class="flex items-center gap-2">
          <UIcon name="i-lucide-library" class="size-4 text-muted" />
          <span class="text-sm font-semibold text-highlighted">Widgets</span>
        </div>
        <UButton
          icon="i-lucide-x"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          aria-label="Close widget library"
          @click="libraryOpen = false"
        />
      </header>

      <div class="min-h-0 flex-1 overflow-y-auto p-2">
        <!-- On canvas -------------------------------------------------------->
        <div class="px-1 pb-1.5 pt-1 text-xs font-medium text-muted">
          On canvas · {{ openCount }}
        </div>
        <p v-if="!openCount" class="px-1 pb-3 text-[11px] text-dimmed">
          No widgets on any screen yet.
        </p>
        <div v-else class="flex flex-col gap-1">
          <LibraryRow
            v-for="g in openGroups"
            :key="g.title"
            :title="g.title"
            :subtitle="groupScreens(g)"
            @rename="renameGroup(g, $event)"
            @dragstart="startDrag($event, 'open', g.instances[0]!.widgetId, g.title)"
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
                :aria-label="g.instances.length > 1 ? 'Cycle through screens' : 'Locate widget'"
                @click="locateGroup(g)"
              />
            </template>
          </LibraryRow>
        </div>

        <!-- Saved widgets ---------------------------------------------------->
        <div class="px-1 pb-1.5 pt-3 text-xs font-medium text-muted">
          Saved widgets · {{ library.length }}
        </div>
        <p v-if="!library.length" class="px-1 text-[11px] text-dimmed">
          Edit a widget's code and it's saved here. Drag any widget onto the canvas to add a copy.
        </p>
        <div v-else class="flex flex-col gap-1">
          <LibraryRow
            v-for="entry in library"
            :key="entry.id"
            :title="entry.title"
            :subtitle="`${entry.versions.length} version${entry.versions.length === 1 ? '' : 's'}`"
            @rename="renameLibrary(entry.id, $event)"
            @dragstart="startDrag($event, 'library', entry.id, entry.title)"
          >
            <template #actions>
              <UButton
                icon="i-lucide-trash-2"
                color="error"
                variant="ghost"
                size="xs"
                square
                class="opacity-0 transition-opacity group-hover:opacity-100"
                aria-label="Delete saved widget"
                @click="pendingDelete = entry"
              />
              <UButton
                icon="i-lucide-plus"
                color="neutral"
                variant="soft"
                size="xs"
                square
                aria-label="Add copy to canvas"
                @click="deployFromLibrary(entry)"
              />
            </template>
          </LibraryRow>
        </div>
      </div>
    </div>

    <!-- Confirm before permanently deleting a saved widget. -->
    <ConfirmModal
      :open="!!pendingDelete"
      title="Delete saved widget?"
      :description="pendingDelete
        ? `This permanently removes “${pendingDelete.title}” from your library. This can't be undone.`
        : ''"
      confirm-label="Delete"
      @update:open="(v) => { if (!v) pendingDelete = null }"
      @confirm="confirmDelete"
    />
  </aside>
</template>
