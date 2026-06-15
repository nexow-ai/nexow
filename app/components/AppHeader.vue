<script setup lang="ts">
const {
  dashboards,
  activeId,
  setActive,
  addDashboard,
  removeDashboard,
  renameDashboard,
  moveDashboard,
  addWidget
} = useDashboards()

const colorMode = useColorMode()
const isDark = computed({
  get: () => colorMode.value === 'dark',
  set: (v) => (colorMode.preference = v ? 'dark' : 'light')
})

// Inline rename of a screen tab.
const editingId = ref<string | null>(null)
const draftName = ref('')
const tabInput = ref<HTMLInputElement[] | HTMLInputElement | null>(null)

function startRename(id: string, name: string) {
  editingId.value = id
  draftName.value = name
  nextTick(() => {
    const el = Array.isArray(tabInput.value) ? tabInput.value[0] : tabInput.value
    el?.focus()
    el?.select()
  })
}

function commitRename() {
  if (editingId.value) renameDashboard(editingId.value, draftName.value)
  editingId.value = null
}

// Drag-to-reorder screen tabs. Reordering happens live as the dragged tab
// enters another, so the row rearranges under the pointer.
const draggingId = ref<string | null>(null)

function onDragStart(id: string, e: DragEvent) {
  draggingId.value = id
  if (e.dataTransfer) {
    e.dataTransfer.effectAllowed = 'move'
    // Firefox needs data set for the drag to initiate.
    e.dataTransfer.setData('text/plain', id)
  }
}

function onDragEnter(id: string) {
  if (draggingId.value && draggingId.value !== id) {
    moveDashboard(draggingId.value, id)
  }
}

function onDragEnd() {
  draggingId.value = null
}
</script>

<template>
  <header
    class="relative z-50 flex h-10 shrink-0 items-center gap-3 border-b border-default bg-default/80 px-3 backdrop-blur"
  >
    <!-- Brand -->
    <div class="flex items-center gap-2 pr-1">
      <div class="flex size-7 items-center justify-center rounded-lg bg-primary text-inverted">
        <UIcon name="i-lucide-layout-grid" class="size-4" />
      </div>
      <span class="hidden text-sm font-semibold tracking-tight text-highlighted sm:inline">Nexow</span>
    </div>

    <div class="h-6 w-px bg-default" />

    <!-- Screen tabs -->
    <nav class="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
      <div
        v-for="d in dashboards"
        :key="d.id"
        :draggable="editingId !== d.id"
        class="group flex shrink-0 items-center gap-1 rounded-lg border px-1 pl-2.5 text-sm transition-colors"
        :class="[
          d.id === activeId
            ? 'border-primary/50 bg-primary/10 text-highlighted'
            : 'border-transparent text-muted hover:bg-elevated hover:text-default',
          draggingId === d.id ? 'opacity-50' : '',
          editingId === d.id ? '' : 'cursor-grab active:cursor-grabbing'
        ]"
        @dragstart="onDragStart(d.id, $event)"
        @dragenter.prevent="onDragEnter(d.id)"
        @dragover.prevent
        @dragend="onDragEnd"
      >
        <input
          v-if="editingId === d.id"
          ref="tabInput"
          v-model="draftName"
          class="w-24 bg-transparent py-1 outline-none"
          @keydown.enter.prevent="commitRename"
          @keydown.esc.prevent="editingId = null"
          @blur="commitRename"
        >
        <button
          v-else
          class="py-1.5"
          @click="setActive(d.id)"
          @dblclick="startRename(d.id, d.name)"
        >
          {{ d.name }}
        </button>

        <UButton
          v-if="dashboards.length > 1"
          icon="i-lucide-x"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          class="opacity-0 transition-opacity group-hover:opacity-100"
          :aria-label="`Remove ${d.name}`"
          @click="removeDashboard(d.id)"
        />
      </div>

      <UButton
        icon="i-lucide-plus"
        color="neutral"
        variant="ghost"
        size="xs"
        square
        class="shrink-0"
        aria-label="Add screen"
        @click="addDashboard()"
      />
    </nav>

    <!-- Actions -->
    <div class="flex shrink-0 items-center gap-2">
      <ConnectorsMenu />
      <UButton
        icon="i-lucide-plus"
        size="sm"
        label="Add widget"
        @click="addWidget()"
      />
      <UButton
        :icon="isDark ? 'i-lucide-moon' : 'i-lucide-sun'"
        color="neutral"
        variant="ghost"
        size="sm"
        square
        aria-label="Toggle color mode"
        @click="isDark = !isDark"
      />
    </div>
  </header>
</template>
