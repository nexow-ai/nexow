<script setup lang="ts">
// One page of the PDF viewer: its canvas, a selectable text layer, and the marks layer.
//
// A page only holds a canvas while it is `near` the viewport; scrolled away it cancels its
// render and frees the canvas, so a 500-page document costs a handful of bitmaps. A zoom
// keeps the old bitmap stretched until the sharp one is ready, rather than flashing white.
import { computed, markRaw, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { PDFDocumentProxy, PDFPageProxy, TextContent } from 'pdfjs-dist/types/src/display/api'
import type { TextLayer } from 'pdfjs-dist'
import type { PdfMark, PdfTool } from '~/files/pdfAnnotations'
import { chainJob, isRenderCancel, loadPdfjs, releaseCanvas, renderPage, type Job, type RenderQueue } from '~/files/pdfRender'
import { viewTransform, type PageGeometry, type PdfRect } from '~/files/pdfView'
import PdfAnnotationLayer from './PdfAnnotationLayer.vue'

const props = defineProps<{
  doc: PDFDocumentProxy
  /** Source page index. */
  source: number
  geom: PageGeometry
  /** Total clockwise rotation as shown. */
  rotation: number
  /** CSS px per point. */
  scale: number
  near: boolean
  queue: RenderQueue
  getText: (source: number) => Promise<TextContent>
  marks: PdfMark[]
  hits: Array<{ rects: PdfRect[], active: boolean }>
  tool: PdfTool
  active: boolean
  color: string
}>()

const emit = defineEmits<{
  add: [mark: PdfMark]
  erase: [id: string]
}>()

const t = computed(() => viewTransform(props.geom, props.scale, props.rotation))
const canvasBox = ref<HTMLElement | null>(null)
const textBox = ref<HTMLElement | null>(null)
const painted = ref(false)

let page: PDFPageProxy | null = null
let canvas: HTMLCanvasElement | null = null
let job: Job<HTMLCanvasElement> | null = null
let jobKey = ''
let shownKey = ''
let zoomTimer: ReturnType<typeof setTimeout> | null = null
let textLayer: TextLayer | null = null
let textRotation = -1
let textPending = false
let alive = true

function getPage(): Promise<PDFPageProxy> {
  if (page) return Promise.resolve(page)
  return props.doc.getPage(props.source + 1).then((p) => (page = markRaw(p)))
}

function render() {
  const key = `${props.scale.toFixed(4)}@${props.rotation}`
  if (key === shownKey) {
    // Zoomed back to what is already on screen.
    job?.cancel()
    job = null
    jobKey = ''
    return void ensureText()
  }
  if (key === jobKey) return
  job?.cancel()
  jobKey = key
  const { scale, rotation } = props
  const mine = props.queue.run(() => chainJob(getPage, (p) => renderPage(p, scale, rotation)))
  job = mine
  mine.promise.then((next) => {
    if (job !== mine || !alive) return releaseCanvas(next)
    job = null
    jobKey = ''
    if (!next || !canvasBox.value) return releaseCanvas(next)
    next.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block'
    const old = canvas
    canvasBox.value.appendChild(next)
    releaseCanvas(old)
    canvas = next
    shownKey = key
    painted.value = true
    void ensureText()
  }, (err) => {
    if (job === mine) {
      job = null
      jobKey = ''
    }
    if (!isRenderCancel(err)) console.warn('[pdf] page render failed', err)
  })
}

function update() {
  if (zoomTimer) clearTimeout(zoomTimer)
  zoomTimer = null
  if (!props.near) return release()
  // A zoom gesture changes scale many times a second: re-render once it settles.
  if (canvas) zoomTimer = setTimeout(render, 140)
  else render()
}

async function ensureText() {
  if (!props.near || !textBox.value || textPending || textRotation === props.rotation) return
  textPending = true
  try {
    const [lib, p, content] = await Promise.all([loadPdfjs(), getPage(), props.getText(props.source)])
    if (!alive || !props.near || !textBox.value) return
    textLayer?.cancel()
    textBox.value.replaceChildren()
    textRotation = props.rotation
    const layer = new lib.TextLayer({ textContentSource: content, container: textBox.value, viewport: p.getViewport({ scale: props.scale, rotation: props.rotation }) })
    textLayer = layer
    await layer.render()
  } catch (err) {
    // Selection is a nicety: a page whose text fails to lay out still reads fine.
    if (!isRenderCancel(err)) console.warn('[pdf] text layer failed', err)
  } finally {
    textPending = false
  }
  if (alive && props.near && textRotation !== props.rotation) void ensureText()
}

function release() {
  job?.cancel()
  job = null
  jobKey = ''
  shownKey = ''
  releaseCanvas(canvas)
  canvas = null
  painted.value = false
  textLayer?.cancel()
  textLayer = null
  textRotation = -1
  textBox.value?.replaceChildren()
  if (page) {
    try {
      page.cleanup()
    } catch {
      // The document may already be gone.
    }
    page = null
  }
}

watch(() => [props.near, props.scale, props.rotation], update)
onMounted(update)
onBeforeUnmount(() => {
  alive = false
  if (zoomTimer) clearTimeout(zoomTimer)
  release()
})
</script>

<template>
  <div class="relative overflow-hidden bg-white shadow-sm ring-1 ring-black/10" :style="{ width: `${t.width}px`, height: `${t.height}px` }">
    <div ref="canvasBox" class="absolute inset-0" />
    <div v-if="near && !painted" class="absolute inset-0 flex items-center justify-center">
      <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-neutral-400" />
    </div>
    <div
      ref="textBox"
      class="nx-pdf-text"
      :class="active ? 'pointer-events-none' : ''"
      :style="{ '--total-scale-factor': String(scale * (geom.userUnit || 1)) }"
    />
    <PdfAnnotationLayer
      v-if="near || marks.length || hits.length"
      :t="t" :page="source" :marks="marks" :hits="hits" :tool="tool" :active="active" :color="color"
      @add="emit('add', $event)" @erase="emit('erase', $event)"
    />
  </div>
</template>

<style>
/* pdf.js's text layer, trimmed from pdfjs-dist/web/pdf_viewer.css: transparent text runs
   laid over the canvas so text can be selected and copied. Unscoped — pdf.js creates the
   spans. */
.nx-pdf-text {
  position: absolute;
  inset: 0;
  overflow: clip;
  line-height: 1;
  text-align: initial;
  letter-spacing: normal;
  word-spacing: normal;
  -webkit-text-size-adjust: none;
  text-size-adjust: none;
  forced-color-adjust: none;
  transform-origin: 0 0;
  caret-color: CanvasText;
  z-index: 1;
  --scale-round-x: 1px;
  --scale-round-y: 1px;
  --min-font-size: 1;
  --text-scale-factor: calc(var(--total-scale-factor) * var(--min-font-size));
  --min-font-size-inv: calc(1 / var(--min-font-size));
}
.nx-pdf-text :is(span, br) {
  color: transparent;
  position: absolute;
  white-space: pre;
  cursor: text;
  transform-origin: 0% 0%;
  -webkit-user-select: text;
  user-select: text;
}
.nx-pdf-text > :not(.markedContent),
.nx-pdf-text .markedContent span:not(.markedContent) {
  z-index: 1;
  --font-height: 0;
  font-size: calc(var(--text-scale-factor) * var(--font-height));
  --scale-x: 1;
  --rotate: 0deg;
  transform: rotate(var(--rotate)) scaleX(var(--scale-x)) scale(var(--min-font-size-inv));
}
.nx-pdf-text .markedContent { display: contents; }
.nx-pdf-text span[role="img"] { -webkit-user-select: none; user-select: none; cursor: default; }
.nx-pdf-text ::selection { background: rgb(0 0 255 / 0.25); color: transparent; }
.nx-pdf-text br::selection { background: transparent; }
.nx-pdf-text[data-main-rotation="90"] { transform: rotate(90deg) translateY(-100%); }
.nx-pdf-text[data-main-rotation="180"] { transform: rotate(180deg) translate(-100%, -100%); }
.nx-pdf-text[data-main-rotation="270"] { transform: rotate(270deg) translateX(-100%); }
</style>
