<script setup lang="ts">
// The layer over one PDF page that shows this session's marks and search hits, and — while
// a tool is active — turns pointer input into new marks. Everything it emits is already in
// PDF user space for the page's SOURCE index (see ~/files/pdfAnnotations).
import { computed, nextTick, ref, watch } from 'vue'
import {
  HIGHLIGHT_OPACITY, INK_WIDTH, TEXT_BASELINE, TEXT_LINE_HEIGHT, TEXT_SIZE,
  markAt, newMarkId, simplifyStroke, toWinAnsi, wrapText,
  type PdfMark, type PdfTool
} from '~/files/pdfAnnotations'
import { pdfRectFromView, screenAngle, viewBaselineAngle, viewRectFromPdf, type PdfPoint, type PdfRect, type ViewTransform } from '~/files/pdfView'

const props = defineProps<{
  t: ViewTransform
  /** Source page index. */
  page: number
  marks: PdfMark[]
  hits: Array<{ rects: PdfRect[], active: boolean }>
  tool: PdfTool
  /** A tool is in use (edit mode, tool ≠ none): the layer takes the pointer. */
  active: boolean
  color: string
}>()

const emit = defineEmits<{
  add: [mark: PdfMark]
  erase: [id: string]
}>()

const box = ref<HTMLElement | null>(null)
const noteEl = ref<HTMLTextAreaElement | null>(null)
type Drag = { kind: 'highlight', x0: number, y0: number, x1: number, y1: number } | { kind: 'ink', pts: PdfPoint[] } | { kind: 'erase' }
const drag = ref<Drag | null>(null)
const note = ref<{ x: number, y: number, text: string } | null>(null)
const hoverId = ref<string | null>(null)

const FONT = 'Helvetica, Arial, sans-serif'

// Flattened per kind so the template needs no narrowing.
interface Shape { id: string, color: string, r?: PdfRect, pts?: string, w?: number, transform?: string, size?: number, lines?: string[] }
const shapes = computed<Shape[]>(() => props.marks.map((m) => {
  if (m.kind === 'highlight') return { id: m.id, color: m.color, r: viewRectFromPdf(props.t, m.rect) }
  if (m.kind === 'ink') {
    const pts = m.points.map((p) => props.t.toView(p)).map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')
    return { id: m.id, color: m.color, pts, w: m.width * props.t.unit }
  }
  const o = props.t.toView(m.at)
  const transform = `translate(${o.x} ${o.y}) rotate(${screenAngle(props.t, m.angle)}) scale(${props.t.unit})`
  return { id: m.id, color: m.color, transform, size: m.size, lines: m.lines }
}))

const hitRects = computed(() => props.hits.flatMap((h) => h.rects.map((r) => ({ r: viewRectFromPdf(props.t, r), active: h.active }))))

const cursor = computed(() => !props.active ? undefined : props.tool === 'text' ? 'text' : props.tool === 'erase' ? 'pointer' : 'crosshair')

let measureCtx: CanvasRenderingContext2D | null = null
function measure(s: string): number {
  measureCtx ??= document.createElement('canvas').getContext('2d')
  if (!measureCtx) return s.length * TEXT_SIZE * 0.5
  measureCtx.font = `${TEXT_SIZE}px ${FONT}`
  return measureCtx.measureText(s).width
}

function pos(e: PointerEvent): PdfPoint {
  const r = box.value!.getBoundingClientRect()
  return { x: e.clientX - r.left, y: e.clientY - r.top }
}

function eraseAt(p: PdfPoint) {
  const hit = markAt(props.marks, props.page, props.t.toPdf(p.x, p.y), 6 / props.t.unit)
  if (hit) emit('erase', hit.id)
}

function onDown(e: PointerEvent) {
  if (!props.active || (e.pointerType === 'mouse' && e.button !== 0)) return
  e.preventDefault()
  const p = pos(e)
  if (props.tool === 'text') {
    if (note.value) commitNote()
    else openNote(p)
    return
  }
  box.value?.setPointerCapture(e.pointerId)
  if (props.tool === 'highlight') drag.value = { kind: 'highlight', x0: p.x, y0: p.y, x1: p.x, y1: p.y }
  else if (props.tool === 'ink') drag.value = { kind: 'ink', pts: [p] }
  else if (props.tool === 'erase') {
    drag.value = { kind: 'erase' }
    eraseAt(p)
  }
}

function onMove(e: PointerEvent) {
  const d = drag.value
  if (!d) {
    if (props.active && props.tool === 'erase') {
      const p = pos(e)
      hoverId.value = markAt(props.marks, props.page, props.t.toPdf(p.x, p.y), 6 / props.t.unit)?.id ?? null
    }
    return
  }
  if (d.kind === 'highlight') {
    const p = pos(e)
    d.x1 = Math.max(0, Math.min(props.t.width, p.x))
    d.y1 = Math.max(0, Math.min(props.t.height, p.y))
  } else if (d.kind === 'ink') {
    // Coalesced events keep a fast stroke smooth instead of a few long segments.
    const events = e.getCoalescedEvents?.() ?? []
    for (const ev of events.length ? events : [e]) d.pts.push(pos(ev))
  } else {
    eraseAt(pos(e))
  }
}

function onUp() {
  const d = drag.value
  drag.value = null
  if (!d) return
  if (d.kind === 'highlight') {
    if (Math.abs(d.x1 - d.x0) < 3 || Math.abs(d.y1 - d.y0) < 3) return
    emit('add', { id: newMarkId(), kind: 'highlight', page: props.page, color: props.color, rect: pdfRectFromView(props.t, d.x0, d.y0, d.x1, d.y1) })
  } else if (d.kind === 'ink') {
    const pts = simplifyStroke(d.pts.map((p) => props.t.toPdf(p.x, p.y)), 0.5 / props.t.unit)
    emit('add', { id: newMarkId(), kind: 'ink', page: props.page, color: props.color, points: pts, width: INK_WIDTH })
  }
}

function openNote(p: PdfPoint) {
  // The click lands mid-way down the first line, where the eye expects the text to be.
  note.value = { x: p.x, y: Math.max(0, p.y - TEXT_LINE_HEIGHT * TEXT_SIZE * props.t.unit / 2), text: '' }
  void nextTick(() => noteEl.value?.focus())
}

function commitNote() {
  const n = note.value
  note.value = null
  if (!n) return
  const text = toWinAnsi(n.text).replace(/\s+$/, '')
  if (!text.trim()) return
  const lines = wrapText(text, Math.max(40, (props.t.width - n.x - 4) / props.t.unit), measure)
  emit('add', {
    id: newMarkId(),
    kind: 'text',
    page: props.page,
    color: props.color,
    at: props.t.toPdf(n.x, n.y + TEXT_BASELINE * TEXT_SIZE * props.t.unit),
    angle: viewBaselineAngle(props.t),
    size: TEXT_SIZE,
    lines,
    width: Math.max(1, ...lines.map(measure))
  })
}

function onNoteKey(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.stopPropagation()
    note.value = null
  } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
    e.preventDefault()
    commitNote()
  }
}

function autosize() {
  const el = noteEl.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${el.scrollHeight}px`
}

// Leaving edit mode (Discard) drops a half-typed note; switching tools commits it (blur).
watch(() => props.active, (on) => {
  if (!on) {
    note.value = null
    drag.value = null
    hoverId.value = null
  }
})
</script>

<template>
  <div
    ref="box"
    class="absolute inset-0 z-[2]"
    :class="active ? 'pointer-events-auto' : 'pointer-events-none'"
    :style="{ cursor, touchAction: active && tool !== 'text' ? 'none' : undefined }"
    @pointerdown="onDown"
    @pointermove="onMove"
    @pointerup="onUp"
    @pointercancel="onUp"
    @pointerleave="hoverId = null"
  >
    <svg class="absolute inset-0 size-full overflow-visible" :viewBox="`0 0 ${t.width} ${t.height}`" aria-hidden="true">
      <rect
        v-for="(h, i) in hitRects"
        :key="`h${i}`"
        :x="h.r.x" :y="h.r.y" :width="h.r.width" :height="h.r.height" rx="2"
        :fill="h.active ? '#ff7a00' : '#ffc400'"
        :fill-opacity="h.active ? 0.45 : 0.3"
        :stroke="h.active ? '#ff7a00' : 'none'"
        stroke-width="1.5"
        style="mix-blend-mode: multiply"
      />
      <template v-for="s in shapes" :key="s.id">
        <rect
          v-if="s.r"
          :x="s.r.x" :y="s.r.y" :width="s.r.width" :height="s.r.height"
          :fill="s.color" :fill-opacity="HIGHLIGHT_OPACITY"
          :class="hoverId === s.id ? 'opacity-40' : ''"
          style="mix-blend-mode: multiply"
        />
        <polyline
          v-else-if="s.pts !== undefined"
          :points="s.pts" fill="none" :stroke="s.color" :stroke-width="s.w"
          stroke-linecap="round" stroke-linejoin="round"
          :class="hoverId === s.id ? 'opacity-40' : ''"
        />
        <g v-else-if="s.lines" :transform="s.transform" :class="hoverId === s.id ? 'opacity-40' : ''">
          <text :font-size="s.size" :fill="s.color" :font-family="FONT" style="white-space: pre">
            <tspan v-for="(line, i) in s.lines" :key="i" x="0" :y="i * (s.size ?? TEXT_SIZE) * TEXT_LINE_HEIGHT">{{ line }}</tspan>
          </text>
        </g>
      </template>
      <rect
        v-if="drag?.kind === 'highlight'"
        :x="Math.min(drag.x0, drag.x1)" :y="Math.min(drag.y0, drag.y1)"
        :width="Math.abs(drag.x1 - drag.x0)" :height="Math.abs(drag.y1 - drag.y0)"
        :fill="color" :fill-opacity="HIGHLIGHT_OPACITY" style="mix-blend-mode: multiply"
      />
      <polyline
        v-else-if="drag?.kind === 'ink'"
        :points="drag.pts.map((p) => `${p.x},${p.y}`).join(' ')" fill="none" :stroke="color"
        :stroke-width="INK_WIDTH * t.unit" stroke-linecap="round" stroke-linejoin="round"
      />
    </svg>
    <textarea
      v-if="note"
      ref="noteEl"
      v-model="note.text"
      rows="1"
      class="absolute m-0 resize-none overflow-hidden rounded-none border border-dashed border-primary bg-white/60 p-0 outline-none"
      :style="{
        left: `${note.x - 1}px`,
        top: `${note.y - 1}px`,
        width: `${Math.max(60, t.width - note.x - 4)}px`,
        fontSize: `${TEXT_SIZE * t.unit}px`,
        lineHeight: TEXT_LINE_HEIGHT,
        fontFamily: FONT,
        color
      }"
      @input="autosize"
      @blur="commitNote"
      @keydown="onNoteKey"
      @pointerdown.stop
    />
  </div>
</template>
