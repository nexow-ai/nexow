<script setup lang="ts">
import type { Widget } from '~/composables/useDashboards'
import { rectsOverlap } from '~/composables/useDashboards'
import {
  getActiveVersion,
  getVersionLogs,
  saveVersionLogs,
  clearVersionLogs,
  type WidgetLogEntry
} from '~/utils/widgetDb'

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

// True only while the user is actively dragging/resizing, so we can animate the
// maximize/minimize toggle without the geometry transition lagging live moves.
const interacting = ref(false)

let mode: 'drag' | 'resize' | null = null
let startX = 0
let startY = 0
let origX = 0
let origY = 0
let origW = 0
let origH = 0

function start(e: PointerEvent, next: 'drag' | 'resize') {
  // Ignore secondary buttons so a right-click opens the menu instead of dragging.
  if (e.button !== 0) return
  if (isLocked.value || maximized.value) return
  mode = next
  interacting.value = true
  emit('focus')
  if (next === 'resize') emit('resizeStart')
  startX = e.clientX
  startY = e.clientY
  const p = px.value
  origX = p.x
  origY = p.y
  origW = p.w
  origH = p.h
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
  e.preventDefault()
  e.stopPropagation()
}

// Other widgets as pixel rectangles (for drag collision).
function otherRects() {
  return props.siblings
    .filter((s) => s.id !== props.widget.id)
    .map((s) => ({
      x: s.fx * props.canvasW,
      y: s.fy * props.canvasH,
      w: s.fw * props.canvasW,
      h: s.fh * props.canvasH
    }))
}

function onMove(e: PointerEvent) {
  const cw = props.canvasW
  const ch = props.canvasH
  if (!cw || !ch) return

  const dx = e.clientX - startX
  const dy = e.clientY - startY

  if (mode === 'drag') {
    const others = otherRects()
    const hits = (r: { x: number; y: number; w: number; h: number }) =>
      others.some((o) => rectsOverlap(r, o))
    const cur = px.value
    const w = cur.w
    const h = cur.h
    // Lock inside the canvas.
    const x = Math.min(Math.max(0, origX + dx), Math.max(0, cw - w))
    const y = Math.min(Math.max(0, origY + dy), Math.max(0, ch - h))
    // Prevent overlap; allow sliding along a neighbour's edge by trying each axis.
    if (!hits({ x, y, w, h })) emit('update', { fx: x / cw, fy: y / ch })
    else if (!hits({ x, y: cur.y, w, h })) emit('update', { fx: x / cw })
    else if (!hits({ x: cur.x, y, w, h })) emit('update', { fy: y / ch })
    // else: fully blocked — keep the current position.
  } else if (mode === 'resize') {
    // Hand the desired size to the cascade engine (which pushes neighbours).
    emit('resize', { w: origW + dx, h: origH + dy })
  }
}

function onUp() {
  if (mode === 'resize') emit('resizeEnd')
  mode = null
  interacting.value = false
  window.removeEventListener('pointermove', onMove)
  window.removeEventListener('pointerup', onUp)
}

onBeforeUnmount(onUp)

// Inline title editing.
const editing = ref(false)
const draftTitle = ref(props.widget.title)
const titleInput = ref<HTMLInputElement | null>(null)

function startEditing() {
  if (isLocked.value) return
  draftTitle.value = props.widget.title
  editing.value = true
  nextTick(() => titleInput.value?.focus())
}

function commitTitle() {
  editing.value = false
  const next = draftTitle.value.trim()
  if (next && next !== props.widget.title) emit('update', { title: next })
}

// Agentic widget: 'ui' renders the active generated code, 'prompt' shows the
// codegen / version-history / logs editor. The active code lives in IndexedDB.
const viewMode = ref<'ui' | 'prompt'>('ui')
const activeCode = ref('')

// Console output / runtime errors streamed up from WidgetRuntime. Kept here (not
// in the runtime) so they survive when the editor unmounts the iframe; the
// editor's Logs tab reads them via a prop. Each version owns its log history,
// persisted in IndexedDB and reloaded when that version becomes active.
const logs = ref<WidgetLogEntry[]>([])
const activeVersionId = ref<string | null>(null)
// How many recent log lines to hydrate when the widget (re)loads, so a refresh
// keeps recent history without pulling a potentially huge backlog.
const INITIAL_LOG_LIMIT = 100

// Writes are batched: a chatty widget can emit many lines per second, so we
// debounce the IndexedDB flush rather than persisting on every entry.
let persistTimer: ReturnType<typeof setTimeout> | null = null

async function flushLogs() {
  if (persistTimer) {
    clearTimeout(persistTimer)
    persistTimer = null
  }
  if (activeVersionId.value) await saveVersionLogs(activeVersionId.value, logs.value)
}

function onLog(entry: WidgetLogEntry) {
  logs.value.push(entry)
  // Cap retained history so a chatty widget can't grow the array unbounded.
  if (logs.value.length > 500) logs.value.splice(0, logs.value.length - 500)
  if (!persistTimer) persistTimer = setTimeout(flushLogs, 800)
}

async function clearLogs() {
  logs.value = []
  if (persistTimer) {
    clearTimeout(persistTimer)
    persistTimer = null
  }
  if (activeVersionId.value) await clearVersionLogs(activeVersionId.value)
}

async function loadCode() {
  // Persist the outgoing version's buffered logs before switching away.
  await flushLogs()
  const v = await getActiveVersion(props.widget.id)
  activeCode.value = v?.code ?? ''
  activeVersionId.value = v?.id ?? null
  // Hydrate the most recent logs for this version so a refresh keeps history;
  // the running iframe appends new lines on top.
  logs.value = v ? await getVersionLogs(v.id, INITIAL_LOG_LIMIT) : []
}

// After generating or restoring a version, show the result in UI mode.
async function onGenerated() {
  await loadCode()
  viewMode.value = 'ui'
}

onMounted(loadCode)
watch(() => props.widget.id, loadCode)

// Don't lose logs buffered since the last debounced flush when the widget unmounts.
onBeforeUnmount(flushLogs)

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

// Removing a widget that holds generated code is destructive, so confirm first
// (mirrors the dashboard's "Clean dashboard" flow). An empty widget just goes.
const confirmRemoveOpen = ref(false)

function requestRemove() {
  if (activeCode.value) confirmRemoveOpen.value = true
  else emit('remove')
}

function confirmRemove() {
  confirmRemoveOpen.value = false
  emit('remove')
}

// Full action list for the right-click menu — mirrors every header control plus
// the per-widget lock / header toggles.
interface MenuItem {
  key: string
  label: string
  icon: string
  danger?: boolean
  separated?: boolean
  run: () => void
}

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

function runItem(item: MenuItem) {
  menuOpen.value = false
  item.run()
}

function onMenuKey(e: KeyboardEvent) {
  if (e.key === 'Escape') menuOpen.value = false
}

watch(menuOpen, (open) => {
  if (open) window.addEventListener('keydown', onMenuKey)
  else window.removeEventListener('keydown', onMenuKey)
})

onBeforeUnmount(() => window.removeEventListener('keydown', onMenuKey))
</script>

<template>
  <div
    class="group absolute flex flex-col overflow-hidden rounded-xl border bg-elevated/70 shadow-sm backdrop-blur-sm"
    :class="[
      active ? 'border-primary/60 shadow-lg ring-1 ring-primary/30' : 'border-default hover:shadow-md',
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
      <input
        v-if="editing"
        ref="titleInput"
        v-model="draftTitle"
        class="w-full bg-transparent text-sm font-medium text-highlighted outline-none"
        @pointerdown.stop
        @keydown.enter.prevent="commitTitle"
        @keydown.esc.prevent="editing = false"
        @blur="commitTitle"
      >
      <span
        v-else
        class="truncate text-sm font-medium text-highlighted"
        @dblclick.stop="startEditing"
      >{{ widget.title }}</span>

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
        <!-- The cross and the (locked) unlock button swap with the same icon-pop
             animation as the screen tabs: unlocking morphs the lock into the cross. -->
        <Transition name="icon-pop" mode="out-in">
          <UButton
            v-if="!isLocked"
            key="close"
            icon="i-lucide-x"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            aria-label="Remove widget"
            @pointerdown.stop
            @click="requestRemove"
          />
          <UButton
            v-else-if="widget.locked"
            key="unlock"
            icon="i-lucide-lock"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            aria-label="Unlock widget"
            @pointerdown.stop
            @click="emit('toggleLock')"
          />
        </Transition>
      </div>
    </div>

    <!-- Body: agentic widget runtime, or the prompt / codegen / logs editor -->
    <div class="relative min-h-0 flex-1">
      <WidgetPromptPanel
        v-if="viewMode === 'prompt'"
        :widget-id="widget.id"
        :logs="logs"
        @generated="onGenerated"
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

    <!-- Right-click context menu. Teleported + fixed so it escapes overflow
         clipping and is positioned in viewport coordinates. -->
    <Teleport to="body">
      <div
        v-if="menuOpen"
        class="fixed inset-0 z-[100]"
        @pointerdown="menuOpen = false"
        @contextmenu.prevent="menuOpen = false"
      >
        <div
          class="absolute min-w-44 rounded-lg border border-default bg-elevated p-1 shadow-lg backdrop-blur-sm"
          :style="{ left: `${menuX}px`, top: `${menuY}px` }"
          @pointerdown.stop
          @contextmenu.prevent.stop
        >
          <template v-for="item in menuItems" :key="item.key">
            <div v-if="item.separated" class="my-1 border-t border-default/60" />
            <button
              class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors"
              :class="item.danger ? 'text-error hover:bg-error/10' : 'text-highlighted hover:bg-default/60'"
              @click="runItem(item)"
            >
              <UIcon :name="item.icon" class="size-4" :class="item.danger ? 'text-error' : 'text-muted'" />
              {{ item.label }}
            </button>
          </template>
        </div>
      </div>
    </Teleport>

    <!-- Confirm before discarding a widget that holds generated code. -->
    <UModal
      v-model:open="confirmRemoveOpen"
      title="Remove widget?"
      :description="`This permanently deletes “${widget.title}” and its generated code. This can't be undone.`"
    >
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton label="Cancel" color="neutral" variant="soft" @click="confirmRemoveOpen = false" />
          <UButton label="Remove" color="error" icon="i-lucide-trash-2" @click="confirmRemove" />
        </div>
      </template>
    </UModal>
  </div>
</template>
