<script setup lang="ts">
import type { ContextMenuItem } from '@nuxt/ui'
import type { Dashboard } from '~/composables/useDashboards'

const {
  dashboards,
  activeId,
  setActive,
  addDashboard,
  removeDashboard,
  renameDashboard,
  moveDashboard,
  toggleLock,
  addWidget,
  libraryOpen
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

function startRename(id: string, name: string, locked: boolean) {
  if (locked) return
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

// Closing a screen is destructive, so confirm first — unless it's already empty,
// in which case there's nothing to lose.
const pendingRemove = ref<Dashboard | null>(null)

function requestRemove(d: Dashboard) {
  if (d.widgets.length) pendingRemove.value = d
  else removeDashboard(d.id)
}

function confirmRemove() {
  if (pendingRemove.value) removeDashboard(pendingRemove.value.id)
  pendingRemove.value = null
}

// Right-click menu for a screen tab.
function tabMenu(d: Dashboard): ContextMenuItem[][] {
  return [
    [
      {
        label: d.locked ? 'Unlock dashboard' : 'Lock dashboard',
        icon: d.locked ? 'i-lucide-lock-open' : 'i-lucide-lock',
        onSelect: () => toggleLock(d.id)
      }
    ]
  ]
}
</script>

<template>
  <header
    class="relative z-50 flex h-9 shrink-0 items-center gap-3 border-b border-default bg-default/80 px-3 backdrop-blur"
  >
    <!-- Brand -->
    <div class="flex shrink-0 items-center pr-1">
      <UColorModeImage
        light="/logo-black.png"
        dark="/logo-white.png"
        alt="Nexow"
        class="h-7 w-auto"
      />
    </div>

    <div class="h-6 w-px bg-default" />

    <!-- Screen tabs -->
    <nav class="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
      <UContextMenu
        v-for="d in dashboards"
        :key="d.id"
        :items="tabMenu(d)"
        :ui="{ content: 'w-48' }"
      >
        <div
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
            class="w-24 text-xs bg-transparent py-1 outline-none"
            @keydown.enter.prevent="commitRename"
            @keydown.esc.prevent="editingId = null"
            @blur="commitRename"
          >
          <button
            v-else
            class="py-1.5 text-xs font-medium text-highlighted"
            @click="setActive(d.id)"
            @dblclick="startRename(d.id, d.name, d.locked ?? false)"
          >
            {{ d.name }}
          </button>

          <!-- Trailing control: a lock while the screen is locked (click to
               unlock), otherwise the close cross. The icon-pop transition
               animates the swap so unlocking morphs the lock back into the cross. -->
          <Transition name="icon-pop" mode="out-in">
            <UButton
              v-if="d.locked"
              key="lock"
              icon="i-lucide-lock"
              color="neutral"
              variant="ghost"
              size="xs"
              square
              class="opacity-0 transition-opacity group-hover:opacity-100"
              :aria-label="`Unlock ${d.name}`"
              @click.stop="toggleLock(d.id)"
            />
            <UButton
              v-else-if="dashboards.length > 1"
              key="close"
              icon="i-lucide-x"
              color="neutral"
              variant="ghost"
              size="xs"
              square
              class="opacity-0 transition-opacity group-hover:opacity-100"
              :aria-label="`Remove ${d.name}`"
              @click.stop="requestRemove(d)"
            />
          </Transition>
        </div>
      </UContextMenu>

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
        size="xs"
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
      <UButton
        icon="i-lucide-library"
        color="neutral"
        variant="ghost"
        size="sm"
        square
        aria-label="Widget library"
        :class="libraryOpen ? 'bg-elevated' : ''"
        @click="libraryOpen = !libraryOpen"
      />
    </div>

    <!-- Confirm before closing a screen that still holds widgets. -->
    <UModal
      :open="!!pendingRemove"
      title="Close screen?"
      :description="pendingRemove
        ? `This permanently deletes “${pendingRemove.name}” and its ${pendingRemove.widgets.length} widget(s). This can't be undone.`
        : ''"
      @update:open="(v) => { if (!v) pendingRemove = null }"
    >
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton label="Cancel" color="neutral" variant="soft" @click="pendingRemove = null" />
          <UButton label="Close screen" color="error" icon="i-lucide-trash-2" @click="confirmRemove" />
        </div>
      </template>
    </UModal>
  </header>
</template>
