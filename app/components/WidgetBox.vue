<script setup lang="ts">
import type { Widget } from '~/composables/useDashboards'

const props = defineProps<{
  widget: Widget
  active?: boolean
}>()

const emit = defineEmits<{
  update: [patch: Partial<Widget>]
  remove: []
  focus: []
}>()

const MIN_W = 140
const MIN_H = 100

let mode: 'drag' | 'resize' | null = null
let startX = 0
let startY = 0
let origX = 0
let origY = 0
let origW = 0
let origH = 0

function start(e: PointerEvent, next: 'drag' | 'resize') {
  mode = next
  emit('focus')
  startX = e.clientX
  startY = e.clientY
  origX = props.widget.x
  origY = props.widget.y
  origW = props.widget.w
  origH = props.widget.h
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
  e.preventDefault()
  e.stopPropagation()
}

function onMove(e: PointerEvent) {
  const dx = e.clientX - startX
  const dy = e.clientY - startY
  if (mode === 'drag') {
    emit('update', { x: Math.max(0, origX + dx), y: Math.max(0, origY + dy) })
  } else if (mode === 'resize') {
    emit('update', {
      w: Math.max(MIN_W, origW + dx),
      h: Math.max(MIN_H, origH + dy)
    })
  }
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
      left: `${widget.x}px`,
      top: `${widget.y}px`,
      width: `${widget.w}px`,
      height: `${widget.h}px`,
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
