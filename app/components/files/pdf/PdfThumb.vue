<script setup lang="ts">
// One page thumbnail. Rendered (at low priority, behind the pages being read) only while
// it is scrolled into the strip, and freed when it leaves.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api'
import { chainJob, isRenderCancel, releaseCanvas, renderPage, type Job, type RenderQueue } from '~/files/pdfRender'
import { pageViewSize, type PageGeometry } from '~/files/pdfView'

const props = defineProps<{
  doc: PDFDocumentProxy
  source: number
  geom: PageGeometry
  rotation: number
  visible: boolean
  queue: RenderQueue
  width: number
}>()

const box = ref<HTMLElement | null>(null)
const size = computed(() => {
  const s = pageViewSize(props.geom, 1, props.rotation)
  const k = props.width / Math.max(1, s.width)
  return { k, height: Math.round(s.height * k) }
})

let canvas: HTMLCanvasElement | null = null
let shown = ''
let job: Job<HTMLCanvasElement> | null = null
let alive = true

function update() {
  if (!props.visible) {
    job?.cancel()
    job = null
    releaseCanvas(canvas)
    canvas = null
    shown = ''
    return
  }
  const key = `${size.value.k.toFixed(5)}@${props.rotation}`
  if (key === shown || job) return
  const { k } = size.value
  const rotation = props.rotation
  const mine = props.queue.run(() => chainJob(() => props.doc.getPage(props.source + 1), (p) => renderPage(p, k, rotation, 1_000_000)), true)
  job = mine
  mine.promise.then((next) => {
    if (job === mine) job = null
    if (!alive || !next || !box.value || !props.visible) return releaseCanvas(next)
    next.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block'
    box.value.appendChild(next)
    releaseCanvas(canvas)
    canvas = next
    shown = key
    // The rotation may have changed while this one was drawing.
    if (`${size.value.k.toFixed(5)}@${props.rotation}` !== key) update()
  }, (err) => {
    if (job === mine) job = null
    if (!isRenderCancel(err)) console.warn('[pdf] thumbnail failed', err)
  })
}

watch(() => [props.visible, props.rotation, size.value.k], update)
onMounted(update)
onBeforeUnmount(() => {
  alive = false
  job?.cancel()
  releaseCanvas(canvas)
})
</script>

<template>
  <div ref="box" class="relative overflow-hidden bg-white shadow-sm ring-1 ring-black/10" :style="{ width: `${width}px`, height: `${size.height}px` }" />
</template>
