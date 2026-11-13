<script setup lang="ts">
// An image file: fitted, zoomable and pannable to read; for its owner, edited on a canvas.
//
// Editing is a list of operations (~/files/imageOps) replayed over the ORIGINAL bitmap, so
// undo is exact and nothing degrades until Save encodes once. The bitmap comes from the
// bytes, never from `url`: the signed URL is cross-origin and would taint the canvas.
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import type { FileExport, FileFormatProps } from '~/files/editor'
import {
  EMPTY_HISTORY, TEXT_LINE_HEIGHT, applyOp, aspectRatio, clampRect, exportTarget, fitAspect,
  pushOp, redoOp, renderOps, textFont, undoOp,
  type AspectPreset, type ImageOp, type ImageTool, type OpHistory, type Point, type Rect, type Size
} from '~/files/imageOps'
import ZoomPane from './image/ZoomPane.vue'
import CropOverlay from './image/CropOverlay.vue'
import EditToolbar from './image/EditToolbar.vue'
import LiveStroke from './image/LiveStroke.vue'

const props = defineProps<FileFormatProps>()
const emit = defineEmits<{ dirty: [dirty: boolean]; error: [message: string] }>()
const { t } = useI18n({ useScope: 'global' })

// ─────────────── view ───────────────
const objectUrl = ref<string | null>(null)
const src = computed(() => props.url ?? objectUrl.value)
const natural = ref<Size>({ w: 0, h: 0 })

function onImageLoad(e: Event) {
  const img = e.target as HTMLImageElement
  // An SVG without width/height has no intrinsic size; give it a square to fit.
  natural.value = img.naturalWidth && img.naturalHeight ? { w: img.naturalWidth, h: img.naturalHeight } : { w: 1024, h: 1024 }
}
onMounted(async () => {
  if (props.url) return
  // No host URL (a device-only file): show the bytes themselves.
  try {
    objectUrl.value = URL.createObjectURL(new Blob([await props.loadBytes()], { type: props.pointer.mime }))
  } catch {
    emit('error', t('files.image.loadFailed'))
  }
})

// ─────────────── edit ───────────────
const phase = ref<'idle' | 'loading' | 'ready' | 'failed'>('idle')
const history = shallowRef<OpHistory>(EMPTY_HISTORY)
const size = ref<Size>({ w: 0, h: 0 })
const canvasEl = shallowRef<HTMLCanvasElement | null>(null)
const host = ref<HTMLElement | null>(null)
const layer = ref<HTMLElement | null>(null)
const crop = ref<InstanceType<typeof CropOverlay> | null>(null)
const textBox = ref<HTMLTextAreaElement | null>(null)
let source: ImageBitmap | null = null
let sourceSize: Size = { w: 0, h: 0 }
let rendered: { ops: readonly ImageOp[]; canvas: HTMLCanvasElement } | null = null
let generation = 0

const tool = ref<ImageTool>('pan')
const color = ref('#ef4444')
const strokeWidth = ref(4)
const textSize = ref(28)
const aspect = ref<AspectPreset>('free')
const portrait = ref(false)
const cropRect = ref<Rect | null>(null)
const textDraft = ref<{ at: Point; value: string; size: number; color: string } | null>(null)
const live = ref<ImageOp | null>(null)

const ratio = computed(() => aspectRatio(aspect.value, portrait.value))
const draws = computed(() => ['draw', 'text', 'rect', 'ellipse', 'arrow'].includes(tool.value))
const pendingCrop = computed(() => {
  if (tool.value !== 'crop' || !cropRect.value) return false
  const r = clampRect(cropRect.value, size.value)
  return r.x !== 0 || r.y !== 0 || r.w !== size.value.w || r.h !== size.value.h
})
const dirty = computed(() => history.value.done.length > 0 || pendingCrop.value || !!textDraft.value?.value.trim())
watch(dirty, (d) => emit('dirty', d))

function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return c
}

/** Show the ops' result: only the new ops when the list grew, a full replay otherwise. */
function render(): boolean {
  if (!source) return false
  const ops = history.value.done
  try {
    let canvas: HTMLCanvasElement
    if (rendered && rendered.ops.length <= ops.length && rendered.ops.every((op, i) => op === ops[i])) {
      canvas = rendered.canvas
      for (const op of ops.slice(rendered.ops.length)) canvas = applyOp(canvas, op, makeCanvas)
    } else {
      canvas = renderOps(source, sourceSize, ops, makeCanvas)
    }
    canvas.style.cssText = 'display:block;width:100%;height:100%'
    rendered = { ops, canvas }
    canvasEl.value = canvas
    if (canvas.width !== size.value.w || canvas.height !== size.value.h) size.value = { w: canvas.width, h: canvas.height }
    return true
  } catch {
    rendered = null
    emit('error', t('files.image.tooLarge'))
    return false
  }
}
watch([host, canvasEl], ([h, c]) => {
  if (h && c && c.parentNode !== h) h.replaceChildren(c)
})

function commit(op: ImageOp) {
  const before = history.value
  history.value = pushOp(before, op)
  if (!render()) {
    history.value = before
    render()
  }
}
function undo() {
  history.value = undoOp(history.value)
  render()
}
function redo() {
  history.value = redoOp(history.value)
  render()
}

async function prepare() {
  const mine = ++generation
  phase.value = 'loading'
  try {
    const bytes = await props.loadBytes()
    const blob = new Blob([bytes], { type: props.pointer.mime })
    // EXIF orientation applied, as <img> shows it; a browser that predates the option's
    // name throws on it, and its default does the same.
    const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' }).catch(() => createImageBitmap(blob))
    if (mine !== generation) {
      bitmap.close()
      return
    }
    source = bitmap
    sourceSize = { w: bitmap.width, h: bitmap.height }
    history.value = EMPTY_HISTORY
    rendered = null
    phase.value = render() ? 'ready' : 'failed'
  } catch {
    if (mine !== generation) return
    phase.value = 'failed'
    emit('error', t('files.image.decodeFailed'))
  }
}

function reset() {
  ++generation
  source?.close()
  source = null
  rendered = null
  canvasEl.value = null
  history.value = EMPTY_HISTORY
  tool.value = 'pan'
  cropRect.value = null
  textDraft.value = null
  live.value = null
  phase.value = 'idle'
  emit('dirty', false)
}

watch(() => props.editing, (on) => (on ? void prepare() : reset()), { immediate: true })

// ─────────────── tools ───────────────
watch(tool, (next, prev) => {
  if (prev === 'text') commitText()
  live.value = null
  cropRect.value = next === 'crop' ? fitAspect(size.value, ratio.value) : null
})
watch(ratio, () => {
  if (tool.value === 'crop') cropRect.value = fitAspect(size.value, ratio.value)
})

function applyCrop() {
  if (pendingCrop.value && cropRect.value) commit({ type: 'crop', rect: clampRect(cropRect.value, size.value) })
  tool.value = 'pan'
}

/** Pointer → image pixels, and image pixels per screen pixel (tool sizes are on-screen sizes). */
function locate(e: PointerEvent): { p: Point; k: number } {
  const r = layer.value!.getBoundingClientRect()
  const k = size.value.w / (r.width || 1)
  return { p: { x: (e.clientX - r.left) * k, y: (e.clientY - r.top) * (size.value.h / (r.height || 1)) }, k }
}

function onToolDown(e: PointerEvent) {
  if (!e.isPrimary || e.button !== 0 || tool.value === 'text') return
  const { p, k } = locate(e)
  layer.value!.setPointerCapture(e.pointerId)
  const width = Math.max(1, strokeWidth.value * k)
  live.value = tool.value === 'draw'
    ? { type: 'draw', color: color.value, width, points: [p] }
    : { type: 'shape', shape: tool.value as 'rect' | 'ellipse' | 'arrow', from: p, to: p, color: color.value, width }
}

function onToolMove(e: PointerEvent) {
  const op = live.value
  if (!op || !e.isPrimary) return
  const { p, k } = locate(e)
  if (op.type === 'draw') {
    const last = op.points[op.points.length - 1]!
    if (Math.hypot(p.x - last.x, p.y - last.y) >= 1.5 * k) live.value = { ...op, points: [...op.points, p] }
  } else if (op.type === 'shape') {
    live.value = { ...op, to: p }
  }
}

function onToolUp(e: PointerEvent) {
  if (tool.value === 'text' && e.isPrimary && e.button === 0) {
    // Placed on pointerup and focused right here, inside the gesture: iOS only raises the
    // keyboard for a focus() made while handling the tap itself.
    const { p, k } = locate(e)
    commitText()
    textDraft.value = { at: p, value: '', size: Math.round(textSize.value * k), color: color.value }
    textBox.value?.focus({ preventScroll: true })
    return
  }
  const op = live.value
  live.value = null
  if (!op) return
  if (op.type === 'shape' && Math.hypot(op.to.x - op.from.x, op.to.y - op.from.y) < op.width) return
  commit(op)
}

function commitText() {
  const d = textDraft.value
  textDraft.value = null
  if (d && d.value.trim()) commit({ type: 'text', at: d.at, text: d.value.replace(/\s+$/, ''), color: d.color, size: d.size })
}
function onTextInput(e: Event) {
  const value = (e.target as HTMLTextAreaElement).value
  if (textDraft.value) textDraft.value = { ...textDraft.value, value }
}
function onTextKey(e: KeyboardEvent) {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    commitText()
    textBox.value?.blur()
  } else if (e.key === 'Escape') {
    e.stopPropagation()
    textDraft.value = null
    textBox.value?.blur()
  }
}

function onGesture() {
  live.value = null
  crop.value?.cancel()
}

function onKey(e: KeyboardEvent) {
  if (!props.editing || phase.value !== 'ready') return
  const el = e.target as HTMLElement | null
  if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return
  const mod = e.metaKey || e.ctrlKey
  const key = e.key.toLowerCase()
  if (mod && key === 'z') {
    e.preventDefault()
    if (e.shiftKey) redo()
    else undo()
  } else if (mod && key === 'y') {
    e.preventDefault()
    redo()
  } else if (key === 'escape' && tool.value === 'crop') {
    tool.value = 'pan'
  }
}
onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey)
  source?.close()
  if (objectUrl.value) URL.revokeObjectURL(objectUrl.value)
})

async function exportFile(): Promise<FileExport | null> {
  if (phase.value !== 'ready') return null
  commitText()
  if (pendingCrop.value) applyCrop()
  const canvas = rendered?.canvas
  if (!history.value.done.length || !canvas) return null
  const target = exportTarget(props.pointer.ext)
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, target.mime, target.quality))
  if (!blob) throw new Error(t('files.image.exportFailed'))
  // A browser without that encoder (WebP on older Safari) hands back a PNG; store it as one.
  if (blob.type !== target.mime) {
    if (blob.type === 'image/png') return { blob, ext: 'png' }
    throw new Error(t('files.image.exportFailed'))
  }
  return { blob, ext: target.ext }
}

defineExpose({ exportFile })
</script>

<template>
  <div class="flex h-full w-full flex-col">
    <template v-if="editing">
      <EditToolbar
        v-if="phase === 'ready'"
        v-model:tool="tool"
        v-model:color="color"
        v-model:width="strokeWidth"
        v-model:text-size="textSize"
        v-model:aspect="aspect"
        v-model:portrait="portrait"
        :can-undo="history.done.length > 0"
        :can-redo="history.undone.length > 0"
        :size="size"
        :compact="compact"
        @rotate="commit({ type: 'rotate', dir: $event })"
        @flip="commit({ type: 'flip', axis: $event })"
        @undo="undo"
        @redo="redo"
        @apply-crop="applyCrop"
        @cancel-crop="tool = 'pan'"
        @resize="commit({ type: 'resize', w: $event.w, h: $event.h })"
      />
      <div class="relative min-h-0 flex-1 bg-elevated/40">
        <div v-if="phase === 'loading'" class="absolute inset-0 flex items-center justify-center gap-2 text-xs text-muted">
          <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin" />
          {{ t('files.image.preparing') }}
        </div>
        <div v-else-if="phase === 'failed'" class="absolute inset-0 flex flex-col items-center justify-center gap-2 px-4 text-center">
          <UIcon name="i-lucide-image-off" class="size-6 text-muted" />
          <p class="text-xs text-muted">{{ t('files.image.decodeFailed') }}</p>
        </div>
        <ZoomPane
          v-else-if="phase === 'ready'"
          :content-width="size.w"
          :content-height="size.h"
          :pan="tool === 'pan' || tool === 'resize'"
          :compact="compact"
          @gesture="onGesture"
        >
          <template #default="{ scale }">
            <div ref="host" class="absolute inset-0 shadow-sm" />
            <LiveStroke v-if="live" :op="live" :size="size" />
            <div
              v-if="draws"
              ref="layer"
              class="absolute inset-0 touch-none"
              :class="tool === 'text' ? 'cursor-text' : 'cursor-crosshair'"
              @pointerdown="onToolDown"
              @pointermove="onToolMove"
              @pointerup="onToolUp"
              @pointercancel="live = null"
              @mousedown.prevent
            />
            <CropOverlay
              v-if="tool === 'crop' && cropRect"
              ref="crop"
              v-model:rect="cropRect"
              :bounds="size"
              :ratio="ratio"
              :scale="scale"
            />
            <!-- Mounted for the whole text tool (hidden without a draft) so a tap can focus it
                 synchronously. -->
            <textarea
              v-if="tool === 'text'"
              ref="textBox"
              :value="textDraft?.value ?? ''"
              rows="1"
              class="absolute m-0 resize-none overflow-hidden whitespace-pre border-0 bg-transparent p-0 [field-sizing:content]"
              :class="textDraft ? '' : 'pointer-events-none opacity-0'"
              :style="textDraft ? {
                left: `${textDraft.at.x}px`,
                top: `${textDraft.at.y}px`,
                font: textFont(textDraft.size),
                lineHeight: TEXT_LINE_HEIGHT,
                color: textDraft.color,
                minWidth: `${textDraft.size * 2}px`,
                outline: `${1.5 / scale}px dashed currentColor`,
                outlineOffset: `${4 / scale}px`
              } : { left: 0, top: 0 }"
              :placeholder="t('files.image.textPlaceholder')"
              :aria-label="t('files.image.tool.text')"
              @input="onTextInput"
              @keydown="onTextKey"
              @blur="commitText"
              @pointerdown.stop
            />
          </template>
        </ZoomPane>
      </div>
    </template>
    <ZoomPane v-else :content-width="natural.w" :content-height="natural.h" :compact="compact">
      <img
        v-if="src"
        :src="src"
        :alt="pointer.name"
        class="block h-full w-full object-contain"
        draggable="false"
        decoding="async"
        @load="onImageLoad"
        @error="emit('error', t('files.image.loadFailed'))"
      >
    </ZoomPane>
  </div>
</template>
