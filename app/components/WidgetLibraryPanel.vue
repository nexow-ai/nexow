<script setup lang="ts">
import type { LibraryEntry } from '~/utils/widgetDb'

const {
  dashboards,
  library,
  libraryOpen,
  loadLibrary,
  deployFromLibrary,
  renameLibrary,
  removeFromLibrary,
  updateWidget,
  highlightWidgetId,
  focusWidget
} = useDashboards()

// Refresh the persisted library whenever the panel is opened.
watch(libraryOpen, (v) => {
  if (v) void loadLibrary()
})

// Inline rename — a single editing slot keyed by row so only one input shows.
const editingKey = ref<string | null>(null)
const draft = ref('')
// Refs inside a v-for collect into an array; only one input is ever rendered
// (single editing slot), so we focus the first present element.
const renameInput = ref<HTMLInputElement[] | HTMLInputElement | null>(null)

function startRename(key: string, current: string) {
  editingKey.value = key
  draft.value = current
  nextTick(() => {
    const el = Array.isArray(renameInput.value) ? renameInput.value[0] : renameInput.value
    el?.focus()
    el?.select()
  })
}

function commitOpenRename(dashboardId: string, widgetId: string) {
  const next = draft.value.trim()
  if (next) updateWidget(dashboardId, widgetId, { title: next })
  editingKey.value = null
}

async function commitLibraryRename(id: string) {
  await renameLibrary(id, draft.value)
  editingKey.value = null
}

// Drag any row onto the canvas to deploy a copy where it's dropped. `payload`
// is `library:<id>` or `open:<widgetId>`; the canvas reads it on drop.
function startDrag(payload: string, label: string, e: DragEvent) {
  if (!e.dataTransfer) return
  e.dataTransfer.effectAllowed = 'copy'
  e.dataTransfer.setData('application/x-nexow-widget', payload)
  // Firefox needs some data on text/plain for the drag to initiate.
  e.dataTransfer.setData('text/plain', label)
}

// Total open widgets across every screen, for the section count + empty state.
const openCount = computed(() => dashboards.value.reduce((n, d) => n + d.widgets.length, 0))

// Confirm before permanently deleting a saved widget.
const pendingDelete = ref<LibraryEntry | null>(null)

async function confirmDelete() {
  if (pendingDelete.value) await removeFromLibrary(pendingDelete.value.id)
  pendingDelete.value = null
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
            <div
              v-for="w in d.widgets"
              :key="w.id"
              :draggable="editingKey !== `open:${w.id}`"
              class="group flex cursor-grab select-none items-center gap-2 rounded-lg border border-default px-2 py-1.5 active:cursor-grabbing"
              @mouseenter="highlightWidgetId = w.id"
              @mouseleave="highlightWidgetId = null"
              @dragstart="startDrag(`open:${w.id}`, w.title, $event)"
            >
              <UIcon name="i-lucide-grip-vertical" class="size-3.5 shrink-0 text-dimmed" />
              <div class="min-w-0 flex-1">
                <input
                  v-if="editingKey === `open:${w.id}`"
                  ref="renameInput"
                  v-model="draft"
                  class="w-full bg-transparent text-sm font-medium text-highlighted outline-none"
                  @keydown.enter.prevent="commitOpenRename(d.id, w.id)"
                  @keydown.esc.prevent="editingKey = null"
                  @blur="commitOpenRename(d.id, w.id)"
                >
                <span
                  v-else
                  class="block truncate text-sm font-medium text-highlighted"
                  @dblclick="startRename(`open:${w.id}`, w.title)"
                >{{ w.title }}</span>
                <span class="truncate text-[11px] text-dimmed">{{ d.name }}</span>
              </div>
              <div class="flex shrink-0 items-center gap-0.5">
                <UButton
                  icon="i-lucide-pencil"
                  color="neutral"
                  variant="ghost"
                  size="xs"
                  square
                  class="opacity-0 transition-opacity group-hover:opacity-100"
                  aria-label="Rename widget"
                  @click="startRename(`open:${w.id}`, w.title)"
                />
                <UButton
                  icon="i-lucide-crosshair"
                  color="neutral"
                  variant="ghost"
                  size="xs"
                  square
                  aria-label="Locate widget"
                  @click="focusWidget(d.id, w.id)"
                />
              </div>
            </div>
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
          <div
            v-for="entry in library"
            :key="entry.id"
            :draggable="editingKey !== `lib:${entry.id}`"
            class="group flex cursor-grab select-none items-center gap-2 rounded-lg border border-default px-2 py-1.5 active:cursor-grabbing"
            @dragstart="startDrag(`library:${entry.id}`, entry.title, $event)"
          >
            <UIcon name="i-lucide-grip-vertical" class="size-3.5 shrink-0 text-dimmed" />
            <div class="min-w-0 flex-1">
              <input
                v-if="editingKey === `lib:${entry.id}`"
                ref="renameInput"
                v-model="draft"
                class="w-full bg-transparent text-sm font-medium text-highlighted outline-none"
                @keydown.enter.prevent="commitLibraryRename(entry.id)"
                @keydown.esc.prevent="editingKey = null"
                @blur="commitLibraryRename(entry.id)"
              >
              <span
                v-else
                class="block truncate text-sm font-medium text-highlighted"
                @dblclick="startRename(`lib:${entry.id}`, entry.title)"
              >{{ entry.title }}</span>
              <span class="truncate text-[11px] text-dimmed">
                {{ entry.versions.length }} version{{ entry.versions.length === 1 ? '' : 's' }}
              </span>
            </div>
            <div class="flex shrink-0 items-center gap-0.5">
              <UButton
                icon="i-lucide-pencil"
                color="neutral"
                variant="ghost"
                size="xs"
                square
                class="opacity-0 transition-opacity group-hover:opacity-100"
                aria-label="Rename saved widget"
                @click="startRename(`lib:${entry.id}`, entry.title)"
              />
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
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Confirm before permanently deleting a saved widget. -->
    <UModal
      :open="!!pendingDelete"
      title="Delete saved widget?"
      :description="pendingDelete
        ? `This permanently removes “${pendingDelete.title}” from your library. This can't be undone.`
        : ''"
      @update:open="(v) => { if (!v) pendingDelete = null }"
    >
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton label="Cancel" color="neutral" variant="soft" @click="pendingDelete = null" />
          <UButton label="Delete" color="error" icon="i-lucide-trash-2" @click="confirmDelete" />
        </div>
      </template>
    </UModal>
  </aside>
</template>
