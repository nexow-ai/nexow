<script setup lang="ts">
import type { ContextMenuItem } from '@nuxt/ui'
import type { Dashboard } from '~/composables/useDashboards'

const props = defineProps<{ dashboard: Dashboard }>()

const {
  updateWidget,
  removeWidget,
  addWidget,
  resizeWidget,
  startResize,
  endResize,
  setCanvasSize,
  toggleLock,
  toggleWidgetLock,
  toggleWidgetHeader,
  clearWidgets,
  deployFromLibrary,
  deployFromWidget
} = useDashboards()

const { library } = useWidgetLibrary()
const { readDrop } = useWidgetDnD()

const focusedId = ref<string | null>(null)

const canvasEl = ref<HTMLElement | null>(null)
// Live canvas size; widgets derive their pixel geometry from these + fractions,
// so they scale proportionally whenever the screen resizes.
const size = ref({ w: 0, h: 0 })

function measure() {
  const el = canvasEl.value
  if (!el) return
  size.value = { w: el.clientWidth, h: el.clientHeight }
  setCanvasSize(el.clientWidth, el.clientHeight)
}

let observer: ResizeObserver | null = null

onMounted(() => {
  measure()
  if (canvasEl.value && typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(() => measure())
    observer.observe(canvasEl.value)
  }
})

onBeforeUnmount(() => {
  observer?.disconnect()
  observer = null
})

const locked = computed(() => !!props.dashboard.locked)

// Show the copy cursor while a library widget hovers the canvas (and, by calling
// preventDefault, mark the canvas as a valid drop target).
function onDragOver(e: DragEvent) {
  if (e.dataTransfer) e.dataTransfer.dropEffect = locked.value ? 'none' : 'copy'
}

// Drop a widget dragged from the library panel — a saved entry (`library:<id>`)
// or an open widget (`open:<id>`) — deploying a copy centred on the drop point.
function onDrop(e: DragEvent) {
  if (locked.value) return
  const payload = readDrop(e)
  const el = canvasEl.value
  if (!payload || !el) return
  const rect = el.getBoundingClientRect()
  const at = { x: e.clientX - rect.left, y: e.clientY - rect.top }
  if (payload.kind === 'library') {
    const entry = library.value.find((x) => x.id === payload.id)
    if (entry) void deployFromLibrary(entry, at)
  } else {
    void deployFromWidget(payload.id, at)
  }
}

// Right-click context menu for the canvas.
const menuItems = computed<ContextMenuItem[][]>(() => [
  [
    {
      label: 'Add widget',
      icon: 'i-lucide-plus',
      disabled: locked.value,
      onSelect: () => addWidget(props.dashboard.id)
    },
    {
      label: locked.value ? 'Unlock dashboard' : 'Lock dashboard',
      icon: locked.value ? 'i-lucide-lock-open' : 'i-lucide-lock',
      onSelect: () => toggleLock(props.dashboard.id)
    }
  ],
  [
    {
      label: 'Clean dashboard',
      icon: 'i-lucide-trash-2',
      color: 'error',
      disabled: locked.value || !props.dashboard.widgets.length,
      onSelect: () => {
        confirmClearOpen.value = true
      }
    }
  ]
])

// Right-click context menu for empty canvas areas (widgets handle their own).
const {
  open: canvasMenuOpen,
  x: canvasMenuX,
  y: canvasMenuY,
  show: showCanvasMenu,
  close: closeCanvasMenu
} = useScopedOverlayContextMenu(`canvas:${props.dashboard.id}`)

function onCanvasContextMenu(e: MouseEvent) {
  showCanvasMenu(e.clientX, e.clientY)
}

const confirmClearOpen = ref(false)

function confirmClear() {
  clearWidgets(props.dashboard.id)
}
</script>

<template>
  <div
    ref="canvasEl"
    class="canvas-grid relative h-full w-full overflow-hidden"
    @pointerdown.self="focusedId = null"
    @contextmenu.self.prevent="onCanvasContextMenu"
    @dragenter.prevent
    @dragover.prevent="onDragOver"
    @drop.prevent="onDrop"
  >
      <!-- Empty state -->
      <div
        v-if="!props.dashboard.widgets.length"
        class="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 text-center"
      >
        <UIcon name="i-lucide-layout-dashboard" class="size-10 text-dimmed" />
        <p class="text-sm text-muted">This screen is empty</p>
        <UButton
          v-if="!locked"
          class="pointer-events-auto"
          icon="i-lucide-plus"
          size="sm"
          variant="soft"
          label="Add a widget"
          @click="addWidget(props.dashboard.id)"
        />
      </div>

      <WidgetBox
        v-for="w in props.dashboard.widgets"
        :key="w.id"
        :widget="w"
        :siblings="props.dashboard.widgets"
        :canvas-w="size.w"
        :canvas-h="size.h"
        :active="focusedId === w.id"
        :locked="locked"
        @focus="focusedId = w.id"
        @update="updateWidget(props.dashboard.id, w.id, $event)"
        @resize-start="startResize(props.dashboard.id, w.id)"
        @resize="resizeWidget(props.dashboard.id, w.id, $event.w, $event.h)"
        @resize-end="endResize()"
        @remove="removeWidget(props.dashboard.id, w.id)"
        @toggle-lock="toggleWidgetLock(props.dashboard.id, w.id)"
        @toggle-header="toggleWidgetHeader(props.dashboard.id, w.id)"
      />
    </div>

  <WidgetContextMenu
    :open="canvasMenuOpen"
    :x="canvasMenuX"
    :y="canvasMenuY"
    :items="menuItems"
    @close="closeCanvasMenu"
  />

  <ConfirmModal
    v-model:open="confirmClearOpen"
    title="Clean dashboard?"
    :description="`This removes all ${props.dashboard.widgets.length} widget(s) from “${props.dashboard.name}”. This can't be undone.`"
    confirm-label="Remove all"
    @confirm="confirmClear"
  />
</template>
