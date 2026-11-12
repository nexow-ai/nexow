<script setup lang="ts">
// The thumbnail strip: jump to a page, and while editing reorder (drag the grip, or arrow
// keys on it), rotate and delete pages. Reordering is pointer-driven rather than HTML5
// drag-and-drop, which most touch browsers don't deliver.
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api'
import type { PageSlot } from '~/files/pdfPageOps'
import type { RenderQueue } from '~/files/pdfRender'
import { LETTER_GEOMETRY, normalizeRotation, type PageGeometry } from '~/files/pdfView'
import PdfThumb from './PdfThumb.vue'

const props = defineProps<{
  doc: PDFDocumentProxy
  slots: PageSlot[]
  geoms: PageGeometry[]
  /** Index of the page being read. */
  current: number
  editing: boolean
  queue: RenderQueue
}>()

const emit = defineEmits<{
  go: [index: number]
  move: [from: number, to: number]
  rotate: [index: number, delta: number]
  remove: [index: number]
}>()

const { t } = useI18n({ useScope: 'global' })

const THUMB_W = 92
const list = ref<HTMLElement | null>(null)
const visible = ref(new Set<number>())
const els = new Map<number, HTMLElement>()
let io: IntersectionObserver | null = null

function geom(source: number): PageGeometry {
  return props.geoms[source] ?? props.geoms[0] ?? LETTER_GEOMETRY
}

function track(source: number, el: unknown) {
  const node = el instanceof HTMLElement ? el : null
  const prev = els.get(source)
  if (prev === node) return
  if (prev) io?.unobserve(prev)
  if (node) {
    els.set(source, node)
    io?.observe(node)
  } else {
    els.delete(source)
  }
}

onMounted(() => {
  io = new IntersectionObserver((entries) => {
    const next = new Set(visible.value)
    for (const e of entries) {
      const source = Number((e.target as HTMLElement).dataset.source)
      if (e.isIntersecting) next.add(source)
      else next.delete(source)
    }
    visible.value = next
  }, { root: list.value, rootMargin: '300px 0px' })
  for (const el of els.values()) io.observe(el)
  reveal()
})

// Keep the page being read in view in the strip (without scrolling anything else).
function reveal() {
  const box = list.value
  const el = els.get(props.slots[props.current]?.source ?? -1)
  if (!box || !el) return
  if (el.offsetTop < box.scrollTop) box.scrollTop = el.offsetTop - 6
  else if (el.offsetTop + el.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = el.offsetTop + el.offsetHeight - box.clientHeight + 6
}
watch(() => props.current, reveal, { flush: 'post' })

// ── Reorder ─────────────────────────────────────────────────────────────────
const drag = ref<{ from: number, insert: number } | null>(null)
let scrollTimer: ReturnType<typeof setInterval> | null = null
let lastY = 0

function insertAt(clientY: number): number {
  for (let i = 0; i < props.slots.length; i++) {
    const el = els.get(props.slots[i]!.source)
    if (!el) continue
    const r = el.getBoundingClientRect()
    if (clientY < r.top + r.height / 2) return i
  }
  return props.slots.length
}

function startDrag(index: number, e: PointerEvent) {
  if (!props.editing || (e.pointerType === 'mouse' && e.button !== 0)) return
  e.preventDefault()
  drag.value = { from: index, insert: index }
  lastY = e.clientY
  window.addEventListener('pointermove', onDragMove)
  window.addEventListener('pointerup', endDrag)
  window.addEventListener('pointercancel', cancelDrag)
  // Near the strip's edges, keep scrolling while the pointer rests there.
  scrollTimer = setInterval(() => {
    const box = list.value
    if (!box || !drag.value) return
    const r = box.getBoundingClientRect()
    const step = lastY < r.top + 32 ? -12 : lastY > r.bottom - 32 ? 12 : 0
    if (step) {
      box.scrollTop += step
      drag.value = { ...drag.value, insert: insertAt(lastY) }
    }
  }, 30)
}

function onDragMove(e: PointerEvent) {
  if (!drag.value) return
  lastY = e.clientY
  drag.value = { ...drag.value, insert: insertAt(e.clientY) }
}

function stopDrag() {
  window.removeEventListener('pointermove', onDragMove)
  window.removeEventListener('pointerup', endDrag)
  window.removeEventListener('pointercancel', cancelDrag)
  if (scrollTimer) clearInterval(scrollTimer)
  scrollTimer = null
}

function endDrag() {
  const d = drag.value
  stopDrag()
  drag.value = null
  if (!d) return
  const to = d.insert > d.from ? d.insert - 1 : d.insert
  if (to !== d.from) emit('move', d.from, to)
}

function cancelDrag() {
  stopDrag()
  drag.value = null
}

function onGripKey(index: number, e: KeyboardEvent) {
  const to = e.key === 'ArrowUp' ? index - 1 : e.key === 'ArrowDown' ? index + 1 : -1
  if (to < 0 || to >= props.slots.length) return
  e.preventDefault()
  emit('move', index, to)
}

onBeforeUnmount(() => {
  stopDrag()
  io?.disconnect()
})
</script>

<template>
  <div ref="list" class="relative h-full overflow-y-auto overscroll-contain p-2" :class="drag ? 'select-none' : ''">
    <div
      v-for="(slot, i) in slots"
      :key="slot.source"
      :ref="(el) => track(slot.source, el)"
      :data-source="slot.source"
      class="relative mb-1.5 flex flex-col items-center gap-1 rounded-md p-1.5"
      :class="[i === current ? 'bg-primary/10 ring-1 ring-primary/50' : 'hover:bg-elevated', drag?.from === i ? 'opacity-40' : '']"
    >
      <div v-if="drag && drag.insert === i" class="absolute inset-x-1 -top-1 h-0.5 rounded-full bg-primary" />
      <button
        type="button"
        class="block rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-primary"
        :aria-label="t('files.pdf.thumbs.goTo', { n: i + 1 })"
        :aria-current="i === current ? 'page' : undefined"
        @click="emit('go', i)"
      >
        <PdfThumb
          :doc="doc" :source="slot.source" :geom="geom(slot.source)"
          :rotation="normalizeRotation(geom(slot.source).rotate + slot.rotation)"
          :visible="visible.has(slot.source)" :queue="queue" :width="THUMB_W"
        />
      </button>
      <div class="flex items-center gap-0.5">
        <UTooltip v-if="editing" :text="t('files.pdf.thumbs.drag')">
          <UButton
            size="xs" color="neutral" variant="ghost" icon="i-lucide-grip-vertical"
            class="cursor-grab touch-none" :aria-label="t('files.pdf.thumbs.drag')"
            @pointerdown="startDrag(i, $event)" @keydown="onGripKey(i, $event)"
          />
        </UTooltip>
        <span class="min-w-5 text-center text-[11px] tabular-nums text-muted">{{ i + 1 }}</span>
      </div>
      <div v-if="editing" class="flex items-center">
        <UTooltip :text="t('files.pdf.thumbs.rotateLeft')">
          <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-rotate-ccw" :aria-label="t('files.pdf.thumbs.rotateLeft')" @click="emit('rotate', i, -90)" />
        </UTooltip>
        <UTooltip :text="t('files.pdf.thumbs.rotateRight')">
          <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-rotate-cw" :aria-label="t('files.pdf.thumbs.rotateRight')" @click="emit('rotate', i, 90)" />
        </UTooltip>
        <UTooltip :text="slots.length > 1 ? t('files.pdf.thumbs.delete') : t('files.pdf.thumbs.lastPage')">
          <UButton
            size="xs" color="error" variant="ghost" icon="i-lucide-trash-2" :disabled="slots.length <= 1"
            :aria-label="t('files.pdf.thumbs.delete')" @click="emit('remove', i)"
          />
        </UTooltip>
      </div>
    </div>
    <div v-if="drag && drag.insert === slots.length" class="mx-1 h-0.5 rounded-full bg-primary" />
  </div>
</template>
