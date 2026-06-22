<script setup lang="ts">
import type { Widget } from '~/composables/useDashboards'
import { useDashboards } from '~/composables/useDashboards'
import { useWidgetDrag } from '~/composables/useWidgetDrag'
import { useWidgetLogs } from '~/composables/useWidgetLogs'
import { useWidgetCode } from '~/composables/useWidgetCode'
import type { MenuItem } from '~/components/ui/WidgetContextMenu.vue'

const props = withDefaults(
  defineProps<{
    widget: Widget
    canvasW: number
    canvasH: number
    active?: boolean
    locked?: boolean
    siblings?: Widget[]
  }>(),
  { siblings: () => [] }
)

const emit = defineEmits<{
  update: [patch: Partial<Widget>]
  resize: [size: { w: number; h: number }]
  resizeStart: []
  resizeEnd: []
  remove: []
  focus: []
  toggleLock: []
  toggleHeader: []
}>()

// Read-only when either the dashboard or this individual widget is locked.
const isLocked = computed(() => props.locked || !!props.widget.locked)

// Highlight this widget while its row is hovered in the library panel.
const { highlightWidgetId } = useDashboards()
const { saveWidgetToLibrary } = useWidgetLibrary()
const highlighting = computed(() => highlightWidgetId.value === props.widget.id)

// Pixel geometry derived from fractional storage + the live canvas size.
const px = computed(() => ({
  x: props.widget.fx * props.canvasW,
  y: props.widget.fy * props.canvasH,
  w: props.widget.fw * props.canvasW,
  h: props.widget.fh * props.canvasH
}))

// Maximize is an ephemeral, host-side override: the widget fills the canvas
// while its stored fractions stay untouched, so minimizing restores the exact
// original size and position.
const maximized = ref(false)

// Stays true for the full maximize *and* minimize animation, so the widget
// renders above its neighbours until it has settled back into its docked spot.
const raised = ref(false)

function toggleMaximize() {
  if (maximized.value) {
    // Minimize: keep `raised` until the shrink animation ends (see onSettled).
    maximized.value = false
  } else {
    raised.value = true
    maximized.value = true
  }
}

// Geometry transition finished — drop the elevation once fully restored.
function onSettled() {
  if (!maximized.value) raised.value = false
}

// Where the box actually renders — full canvas when maximized, otherwise its
// stored geometry.
const box = computed(() =>
  maximized.value ? { x: 0, y: 0, w: props.canvasW, h: props.canvasH } : px.value
)

// Pointer drag/resize interaction (collision/clamp + cascade resize live in the
// composable). `interacting` toggles the geometry transition while moving.
const { interacting, start } = useWidgetDrag({
  widgetId: () => props.widget.id,
  canvasW: () => props.canvasW,
  canvasH: () => props.canvasH,
  siblings: () => props.siblings,
  blocked: () => isLocked.value || maximized.value,
  px: () => px.value,
  onUpdate: (patch) => emit('update', patch),
  onResize: (size) => emit('resize', size),
  onResizeStart: () => emit('resizeStart'),
  onResizeEnd: () => emit('resizeEnd'),
  onFocus: () => emit('focus')
})

// Agentic widget: 'ui' renders the active generated code, 'prompt' shows the
// codegen / version-history / logs editor. The active code lives in IndexedDB.
const viewMode = ref<'ui' | 'prompt'>('ui')
const code = useWidgetCode()
const activeCode = code.activeCode

// Console output / runtime errors streamed up from WidgetRuntime, buffered + each
// version's history persisted to IndexedDB.
const { logs, onLog, clearLogs, flushLogs, hydrateFor } = useWidgetLogs()

async function loadCode() {
  // Persist the outgoing version's buffered logs before switching away.
  await flushLogs()
  const vid = await code.loadCode(props.widget.id)
  // Hydrate the most recent logs for this version so a refresh keeps history;
  // the running iframe appends new lines on top.
  await hydrateFor(vid)
}

// After generating or restoring a version, show the result in UI mode. A real
// code change (not a plain restore) is also snapshotted into the widget library.
async function onGenerated(opts?: { savedVersion?: boolean }) {
  await loadCode()
  viewMode.value = 'ui'
  if (opts?.savedVersion) void saveWidgetToLibrary(props.widget.id, props.widget.title)
}

onMounted(loadCode)
watch(() => props.widget.id, loadCode)

// Right-click context menu (lock/unlock, show/hide header). Rendered in a
// fixed-position overlay so the widget's `overflow-hidden` can't clip it.
const menuOpen = ref(false)
const menuX = ref(0)
const menuY = ref(0)

function openMenu(clientX: number, clientY: number) {
  emit('focus')
  // Keep the menu (~176×88px) inside the viewport.
  const vw = window.innerWidth
  const vh = window.innerHeight
  menuX.value = Math.min(clientX, vw - 184)
  menuY.value = Math.min(clientY, vh - 96)
  menuOpen.value = true
}

function onContextMenu(e: MouseEvent) {
  openMenu(e.clientX, e.clientY)
}

// Closing is non-destructive: a widget with generated code is archived into the
// widget library (browse/restore it from the header's library panel), so there's
// nothing to confirm — it just closes.
function requestRemove() {
  emit('remove')
}

// Full action list for the right-click menu — mirrors every header control plus
// the per-widget lock / header toggles.
const menuItems = computed<MenuItem[]>(() => {
  const items: MenuItem[] = [
    {
      key: 'view',
      label: viewMode.value === 'prompt' ? 'Show widget' : 'Edit prompt',
      icon: viewMode.value === 'prompt' ? 'i-lucide-layout-dashboard' : 'i-lucide-wand-sparkles',
      run: () => {
        viewMode.value = viewMode.value === 'prompt' ? 'ui' : 'prompt'
      }
    },
    {
      key: 'maximize',
      label: maximized.value ? 'Restore' : 'Maximize',
      icon: maximized.value ? 'i-lucide-minimize-2' : 'i-lucide-maximize-2',
      run: toggleMaximize
    },
    {
      key: 'lock',
      label: props.widget.locked ? 'Unlock widget' : 'Lock widget',
      icon: props.widget.locked ? 'i-lucide-lock-open' : 'i-lucide-lock',
      run: () => emit('toggleLock')
    },
    {
      key: 'header',
      label: props.widget.headerHidden ? 'Show header' : 'Hide header',
      icon: props.widget.headerHidden ? 'i-lucide-panel-top' : 'i-lucide-panel-top-dashed',
      run: () => emit('toggleHeader')
    }
  ]
  if (!isLocked.value) {
    items.push({
      key: 'remove',
      label: 'Remove widget',
      icon: 'i-lucide-x',
      danger: true,
      separated: true,
      run: requestRemove
    })
  }
  return items
})
</script>

<template>
  <div
    class="group absolute flex flex-col overflow-hidden rounded-xl border bg-elevated/70 shadow-sm backdrop-blur-sm"
    :class="[
      highlighting
        ? 'border-primary ring-2 ring-primary shadow-lg'
        : active
          ? 'border-primary/60 shadow-lg ring-1 ring-primary/30'
          : 'border-default hover:shadow-md',
      interacting ? 'transition-shadow' : 'transition-[left,top,width,height,box-shadow] duration-300 ease-in-out'
    ]"
    :style="{
      left: `${box.x}px`,
      top: `${box.y}px`,
      width: `${box.w}px`,
      height: `${box.h}px`,
      zIndex: raised ? 40 : active ? 30 : 10
    }"
    @pointerdown="emit('focus')"
    @contextmenu.prevent.stop="onContextMenu"
    @transitionend.self="onSettled"
  >
    <!-- Drag handle / header. Collapses to zero height (rather than unmounting)
         so showing/hiding it animates smoothly while the body grows to fill. -->
    <div
      class="flex shrink-0 touch-none items-center justify-between gap-1 overflow-hidden border-b bg-default/40 px-2 transition-all duration-300 ease-in-out"
      :class="[
        widget.headerHidden ? 'pointer-events-none h-0 border-transparent opacity-0' : 'h-9 border-default/70 opacity-100',
        isLocked || maximized ? 'cursor-default' : 'cursor-grab active:cursor-grabbing'
      ]"
      @pointerdown="start($event, 'drag')"
    >
      <EditableLabel
        :model-value="widget.title"
        :editable="!isLocked"
        @update:model-value="emit('update', { title: $event })"
      />

      <!-- Controls fade in only while the widget is hovered (matching the close
           cross), keeping the header clean at rest. -->
      <div class="flex items-center gap-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
        <!-- The editor toggle is meaningless on a locked widget, so it's hidden. -->
        <UButton
          v-if="!isLocked"
          :icon="viewMode === 'prompt' ? 'i-lucide-layout-dashboard' : 'i-lucide-wand-sparkles'"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :aria-label="viewMode === 'prompt' ? 'Show widget' : 'Edit widget prompt'"
          @pointerdown.stop
          @click="viewMode = viewMode === 'prompt' ? 'ui' : 'prompt'"
        />
        <UButton
          :icon="maximized ? 'i-lucide-minimize-2' : 'i-lucide-maximize-2'"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :aria-label="maximized ? 'Restore widget' : 'Maximize widget'"
          @pointerdown.stop
          @click="toggleMaximize"
        />
        <!-- The cross (remove) and the per-widget unlock button swap with the
             icon-pop animation: shows close when unlocked, the lock when this
             widget is individually locked. -->
        <LockCloseButton
          v-if="!isLocked || widget.locked"
          :locked="!!widget.locked"
          :closable="!isLocked"
          close-label="Remove widget"
          unlock-label="Unlock widget"
          @close="requestRemove"
          @unlock="emit('toggleLock')"
        />
      </div>
    </div>

    <!-- Body: agentic widget runtime, or the prompt / codegen / logs editor -->
    <div class="relative min-h-0 flex-1">
      <WidgetPromptPanel
        v-if="viewMode === 'prompt'"
        :widget-id="widget.id"
        :widget-title="widget.title"
        :logs="logs"
        @generated="onGenerated"
        @rename="emit('update', { title: $event })"
        @clear-logs="clearLogs"
      />
      <WidgetRuntime
        v-else-if="activeCode"
        :code="activeCode"
        @contextmenu="openMenu($event.x, $event.y)"
        @dblclick="toggleMaximize"
        @log="onLog"
      />
      <button
        v-else
        class="flex h-full w-full flex-col items-center justify-center gap-2 select-none text-xs text-dimmed transition-colors hover:text-muted"
        @click="viewMode = 'prompt'"
      >
        <UIcon name="i-lucide-wand-sparkles" class="size-5" />
        <span>Describe this widget</span>
      </button>
    </div>

    <!-- Resize handle (bottom-right corner) -->
    <div
      v-if="!isLocked && !maximized"
      class="absolute bottom-0 right-0 h-4 w-4 cursor-se-resize touch-none"
      @pointerdown="start($event, 'resize')"
    >
      <svg
        class="absolute bottom-0.5 right-0.5 text-muted"
        width="10"
        height="10"
        viewBox="0 0 10 10"
        fill="none"
      >
        <path d="M9 1 1 9M9 5 5 9" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />
      </svg>
    </div>

    <!-- Right-click context menu (teleported + fixed). -->
    <WidgetContextMenu :open="menuOpen" :x="menuX" :y="menuY" :items="menuItems" @close="menuOpen = false" />
  </div>
</template>
