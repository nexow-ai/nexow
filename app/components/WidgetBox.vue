<script setup lang="ts">
import type { Widget } from '~/composables/useDashboards'
import { rectsOverlap } from '~/composables/useDashboards'

const props = withDefaults(
  defineProps<{
    widget: Widget
    canvasW: number
    canvasH: number
    active?: boolean
    siblings?: Widget[]
  }>(),
  { siblings: () => [] }
)

const emit = defineEmits<{
  update: [patch: Partial<Widget>]
  updateMany: [updates: Array<{ id: string; patch: Partial<Widget> }>]
  remove: []
  focus: []
}>()

const MIN_W = 140
const MIN_H = 100

// Pixel geometry derived from fractional storage + the live canvas size.
const px = computed(() => ({
  x: props.widget.fx * props.canvasW,
  y: props.widget.fy * props.canvasH,
  w: props.widget.fw * props.canvasW,
  h: props.widget.fh * props.canvasH
}))

interface PxRect {
  id: string
  x: number
  y: number
  w: number
  h: number
}

let mode: 'drag' | 'resize' | null = null
let startX = 0
let startY = 0
let origX = 0
let origY = 0
let origW = 0
let origH = 0
// Neighbour geometry captured at the start of a resize, so a push is measured
// against where each widget began (letting them return to their original size).
let snapNbrs: PxRect[] = []

function start(e: PointerEvent, next: 'drag' | 'resize') {
  mode = next
  emit('focus')
  startX = e.clientX
  startY = e.clientY
  const p = px.value
  origX = p.x
  origY = p.y
  origW = p.w
  origH = p.h
  snapNbrs = otherRects()
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
  e.preventDefault()
  e.stopPropagation()
}

// Neighbours as pixel rectangles for collision tests.
function otherRects(): PxRect[] {
  return props.siblings
    .filter((s) => s.id !== props.widget.id)
    .map((s) => ({
      id: s.id,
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
  const others = otherRects()
  const hits = (r: { x: number; y: number; w: number; h: number }) =>
    others.some((o) => rectsOverlap(r, o))
  const cur = px.value

  if (mode === 'drag') {
    const w = cur.w
    const h = cur.h
    // Lock inside the canvas.
    const x = Math.min(Math.max(0, origX + dx), Math.max(0, cw - w))
    const y = Math.min(Math.max(0, origY + dy), Math.max(0, ch - h))
    // Prevent overlap; allow sliding along a neighbour's edge by trying each axis
    // alone, measured from the last valid position.
    if (!hits({ x, y, w, h })) emitPos(x, y)
    else if (!hits({ x, y: cur.y, w, h })) emitPos(x, cur.y)
    else if (!hits({ x: cur.x, y, w, h })) emitPos(cur.x, y)
    // else: fully blocked — keep the current position.
  } else if (mode === 'resize') {
    onResize(dx, dy, cw, ch)
  }
}

function onResize(dx: number, dy: number, cw: number, ch: number) {
  // Top-left stays fixed; only the right/bottom edges move (bottom-right handle).
  const x = origX
  const y = origY
  let w = Math.max(MIN_W, Math.min(origW + dx, cw - x))
  let h = Math.max(MIN_H, Math.min(origH + dy, ch - y))

  // Neighbours that touch the moving edges (measured against the gesture's start).
  const vOverlap = (b: PxRect) => y < b.y + b.h && y + origH > b.y
  const hOverlap = (b: PxRect) => x < b.x + b.w && x + origW > b.x
  const rightN = snapNbrs.filter((b) => vOverlap(b) && b.x + 0.5 >= x + origW)
  const bottomN = snapNbrs.filter((b) => hOverlap(b) && b.y + 0.5 >= y + origH)

  // Cap A's right edge so any pushed neighbour keeps at least its minimum width.
  let aRight = x + w
  for (const b of rightN) {
    if (aRight > b.x) aRight = Math.min(aRight, b.x + b.w - MIN_W)
  }
  aRight = Math.max(aRight, x + MIN_W)
  w = aRight - x

  // Same for the bottom edge against neighbours below.
  let aBottom = y + h
  for (const b of bottomN) {
    if (aBottom > b.y) aBottom = Math.min(aBottom, b.y + b.h - MIN_H)
  }
  aBottom = Math.max(aBottom, y + MIN_H)
  h = aBottom - y

  // A neighbour that was touching A's edge stays glued to it (its far edge fixed):
  // it shrinks as A grows and grows as A shrinks. A neighbour with a gap is only
  // pushed once A reaches it, and never pulled.
  const TOUCH = 2
  const updates: Array<{ id: string; patch: Partial<Widget>; rect: PxRect }> = []
  for (const b of rightN) {
    const touching = b.x - (x + origW) <= TOUCH
    const left = touching ? aRight : Math.max(aRight, b.x)
    const width = b.x + b.w - left
    updates.push({
      id: b.id,
      patch: { fx: left / cw, fw: width / cw },
      rect: { id: b.id, x: left, y: b.y, w: width, h: b.h }
    })
  }
  for (const b of bottomN) {
    const touching = b.y - (y + origH) <= TOUCH
    const top = touching ? aBottom : Math.max(aBottom, b.y)
    const height = b.y + b.h - top
    updates.push({
      id: b.id,
      patch: { fy: top / ch, fh: height / ch },
      rect: { id: b.id, x: b.x, y: top, w: b.w, h: height }
    })
  }

  // Safety: assemble the resulting layout and bail if anything still overlaps
  // (e.g. a diagonal neighbour reached by growing both edges at once).
  const finalRects = new Map<string, PxRect>()
  for (const b of snapNbrs) finalRects.set(b.id, b)
  for (const u of updates) finalRects.set(u.id, u.rect)
  const all: PxRect[] = [{ id: props.widget.id, x, y, w, h }, ...finalRects.values()]
  const eps = 0.5
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      const a = all[i]!
      const b = all[j]!
      if (a.x < b.x + b.w - eps && a.x + a.w - eps > b.x && a.y < b.y + b.h - eps && a.y + a.h - eps > b.y) {
        return // would overlap — keep the last valid layout
      }
    }
  }

  emit('updateMany', [
    ...updates.map((u) => ({ id: u.id, patch: u.patch })),
    { id: props.widget.id, patch: { fw: w / cw, fh: h / ch } }
  ])
}

function emitPos(x: number, y: number) {
  emit('update', { fx: x / props.canvasW, fy: y / props.canvasH })
}

function onUp() {
  mode = null
  window.removeEventListener('pointermove', onMove)
  window.removeEventListener('pointerup', onUp)
}

onBeforeUnmount(onUp)

// Inline title editing.
const editing = ref(false)
const draftTitle = ref(props.widget.title)

function startEditing() {
  draftTitle.value = props.widget.title
  editing.value = true
  nextTick(() => titleInput.value?.focus())
}

const titleInput = ref<HTMLInputElement | null>(null)

function commitTitle() {
  editing.value = false
  const next = draftTitle.value.trim()
  if (next && next !== props.widget.title) emit('update', { title: next })
}
</script>

<template>
  <div
    class="group absolute flex flex-col overflow-hidden rounded-xl border bg-elevated/70 shadow-sm backdrop-blur-sm transition-shadow"
    :class="active ? 'border-primary/60 shadow-lg ring-1 ring-primary/30' : 'border-default hover:shadow-md'"
    :style="{
      left: `${px.x}px`,
      top: `${px.y}px`,
      width: `${px.w}px`,
      height: `${px.h}px`,
      zIndex: active ? 30 : 10
    }"
    @pointerdown="emit('focus')"
  >
    <!-- Drag handle / header -->
    <div
      class="flex h-9 shrink-0 cursor-grab touch-none items-center justify-between gap-1 border-b border-default/70 bg-default/40 px-2 active:cursor-grabbing"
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

      <UButton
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

    <!-- Empty body -->
    <div class="flex flex-1 items-center justify-center select-none">
      <span class="text-xs text-dimmed">Empty widget</span>
    </div>

    <!-- Resize handle (bottom-right corner) -->
    <div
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
  </div>
</template>
