<script setup lang="ts">
import type { LibraryEntry } from '~/utils/widgetDb'

const {
  dashboards,
  deployFromLibrary,
  updateWidget,
  highlightWidgetId,
  focusWidget
} = useDashboards()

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

// Total open widgets across every screen, for the section count + empty state.
const openCount = computed(() => dashboards.value.reduce((n, d) => n + d.widgets.length, 0))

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
      <header class="flex shrink-0 items-center justify-between gap-2 border-b border-default px-3 py-2">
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
          <template v-for="d in dashboards" :key="d.id">
            <LibraryRow
              v-for="w in d.widgets"
              :key="w.id"
              :title="w.title"
              :subtitle="d.name"
              @rename="updateWidget(d.id, w.id, { title: $event })"
              @dragstart="startDrag($event, 'open', w.id, w.title)"
              @mouseenter="highlightWidgetId = w.id"
              @mouseleave="highlightWidgetId = null"
            >
              <template #actions>
                <UButton
                  icon="i-lucide-crosshair"
                  color="neutral"
                  variant="ghost"
                  size="xs"
                  square
                  class="opacity-0 transition-opacity group-hover:opacity-100"
                  aria-label="Locate widget"
                  @click="focusWidget(d.id, w.id)"
                />
              </template>
            </LibraryRow>
          </template>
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
