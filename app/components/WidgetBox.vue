<script setup lang="ts">
import type { Widget } from '~/composables/useDashboards'
import { rectsOverlap } from '~/composables/useDashboards'
import { getActiveVersion } from '~/utils/widgetDb'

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
// codegen / version-history panel. The active code lives in IndexedDB.
const viewMode = ref<'ui' | 'prompt'>('ui')
const activeCode = ref('')

async function loadCode() {
  const v = await getActiveVersion(props.widget.id)
  activeCode.value = v?.code ?? ''
}

// After generating or restoring a version, show the result in UI mode.
async function onGenerated() {
  await loadCode()
  viewMode.value = 'ui'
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

function runMenu(action: 'lock' | 'header') {
  menuOpen.value = false
  if (action === 'lock') emit('toggleLock')
  else emit('toggleHeader')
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
    <!-- Drag handle / header -->
    <div
      v-if="!widget.headerHidden"
      class="flex h-9 shrink-0 touch-none items-center justify-between gap-1 border-b border-default/70 bg-default/40 px-2"
      :class="isLocked || maximized ? 'cursor-default' : 'cursor-grab active:cursor-grabbing'"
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

      <div class="flex items-center gap-1">
        <UButton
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
        <UButton
          v-if="!isLocked"
          icon="i-lucide-x"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          class="opacity-0 transition-opacity group-hover:opacity-100"
          aria-label="Remove widget"
          @pointerdown.stop
          @click="emit('remove')"
        />
      </div>
    </div>

    <!-- Body: agentic widget runtime, or the prompt / codegen panel -->
    <div class="relative min-h-0 flex-1">
      <WidgetPromptPanel
        v-if="viewMode === 'prompt'"
        :widget-id="widget.id"
        @generated="onGenerated"
      />
      <WidgetRuntime
        v-else-if="activeCode"
        :code="activeCode"
        @contextmenu="openMenu($event.x, $event.y)"
        @dblclick="toggleMaximize"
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
          <button
            class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-highlighted transition-colors hover:bg-default/60"
            @click="runMenu('lock')"
          >
            <UIcon :name="widget.locked ? 'i-lucide-lock-open' : 'i-lucide-lock'" class="size-4 text-muted" />
            {{ widget.locked ? 'Unlock widget' : 'Lock widget' }}
          </button>
          <button
            class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-highlighted transition-colors hover:bg-default/60"
            @click="runMenu('header')"
          >
            <UIcon :name="widget.headerHidden ? 'i-lucide-panel-top' : 'i-lucide-panel-top-dashed'" class="size-4 text-muted" />
            {{ widget.headerHidden ? 'Show header' : 'Hide header' }}
          </button>
        </div>
      </div>
    </Teleport>
  </div>
</template>
