<script setup lang="ts">
// A PDF in FileViewer: pdf.js renders it, pdf-lib writes every edit (see ~/files/editor for
// the contract).
//
// Reading: one continuous column of pages, drawn lazily as they near the viewport, with
// zoom, a page counter, thumbnails, find and selectable text. Editing: highlight / ink /
// text marks, page reorder / rotate / delete in the thumbnail strip, and the Form panel.
// Edits stay a pure model (~/files/pdfAnnotations, ~/files/pdfPageOps) until Save hands
// them to applyPdfEdits — pdf.js's own editor layer is deliberately not used.
import { computed, markRaw, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFPageProxy, TextContent } from 'pdfjs-dist/types/src/display/api'
import type { FileFormatExpose, FileFormatProps } from '~/files/editor'
import { HIGHLIGHT_COLORS, PEN_COLORS, commitHistory, createHistory, redoHistory, undoHistory, type PdfMark, type PdfTool } from '~/files/pdfAnnotations'
import { PdfEditError, formChanges, readPdfForm, type PdfFormField, type PdfFormValue } from '~/files/pdfForm'
import { applyPdfEdits, deletePage, hasEdits, initialPages, movePage, rotatePage, type PageSlot } from '~/files/pdfPageOps'
import { createRenderQueue, openPdf, pdfOpenError, textContentCache } from '~/files/pdfRender'
import { CSS_UNITS, LETTER_GEOMETRY, clampZoom, normalizeRotation, pageViewSize, resolveZoom, stepZoom, viewRectFromPdf, viewTransform, type PageGeometry, type PdfRect, type ZoomMode } from '~/files/pdfView'
import { usePdfSearch } from '~/files/usePdfSearch'
import PdfPage from './pdf/PdfPage.vue'
import PdfToolbar from './pdf/PdfToolbar.vue'
import PdfThumbnails from './pdf/PdfThumbnails.vue'
import PdfFormPanel from './pdf/PdfFormPanel.vue'
import PdfSearchBar from './pdf/PdfSearchBar.vue'

const props = withDefaults(defineProps<FileFormatProps>(), { compact: false })
const emit = defineEmits<{ dirty: [dirty: boolean], error: [message: string] }>()
const { t } = useI18n({ useScope: 'global' })

// ── Document ────────────────────────────────────────────────────────────────
const doc = shallowRef<PDFDocumentProxy | null>(null)
const geoms = shallowRef<PageGeometry[]>([])
const state = ref<'loading' | 'ready' | 'error'>('loading')
const failure = ref('')
const queue = createRenderQueue(2)
let task: PDFDocumentLoadingTask | null = null
let textOf: ((source: number) => Promise<TextContent>) | null = null
let alive = true

const geomOfPage = (p: PDFPageProxy): PageGeometry => ({ view: p.view.slice(0, 4) as PageGeometry['view'], userUnit: p.userUnit || 1, rotate: p.rotate })
const geomOf = (source: number) => geoms.value[source] ?? geoms.value[0] ?? LETTER_GEOMETRY
const rotationOf = (slot: PageSlot) => normalizeRotation(geomOf(slot.source).rotate + slot.rotation)
const getText = (source: number) => textOf!(source)

// An open that fails for no reason the file itself explains — pdf.js or its worker didn't
// load, the download dropped — is usually fine a moment later. A File widget meets those
// at the worst time: it opens while the rest of the page boots, and after a reload is the
// first time its bytes come from the network instead of memory. So a 'failed' open logs
// the real error (the message on screen can't name it), retries once by itself, then
// offers Try again. A password or a broken file fails the same way every time: no retry.
const RETRY_DELAY_MS = 800
const retryable = ref(false)
let autoRetried = false
let retryTimer: ReturnType<typeof setTimeout> | null = null

async function open() {
  state.value = 'loading'
  retryable.value = false
  let opened: Awaited<ReturnType<typeof openPdf>> | null = null
  try {
    opened = await openPdf(await props.loadBytes())
    if (!alive) return void opened.task.destroy()
    const d = markRaw(opened.doc)
    // Every page is laid out at page 1's size until its own is known (sizes rarely differ).
    const first = geomOfPage(await d.getPage(1))
    if (!alive) return void opened.task.destroy()
    task = opened.task
    geoms.value = Array.from({ length: d.numPages }, () => first)
    history.value = createHistory({ pages: initialPages(d.numPages), marks: [] })
    textOf = textContentCache(d)
    doc.value = d
    state.value = 'ready'
    if (failure.value) {
      failure.value = ''
      emit('error', '')
    }
    void loadGeometries(d)
  } catch (err) {
    void opened?.task.destroy()
    if (!alive) return
    const reason = pdfOpenError(err)
    if (reason === 'failed') {
      console.warn('[nexow] PDF could not be opened', props.pointer.name, err)
      if (!autoRetried) {
        autoRetried = true
        retryTimer = setTimeout(() => {
          retryTimer = null
          if (alive) void open()
        }, RETRY_DELAY_MS)
        return
      }
    }
    state.value = 'error'
    retryable.value = reason === 'failed'
    failure.value = t(`files.pdf.error.${reason}`)
    emit('error', failure.value)
  }
}

function retry() {
  if (state.value !== 'error') return
  void open()
}

onMounted(() => void open())

async function loadGeometries(d: PDFDocumentProxy) {
  const out = geoms.value.slice()
  for (let i = 1; i < d.numPages; i++) {
    try {
      out[i] = geomOfPage(await d.getPage(i + 1))
    } catch {
      // Keep the guess; the page reports its own error when drawn.
    }
    if (!alive) return
    if (i % 24 === 0 || i === d.numPages - 1) void keepPlace(() => (geoms.value = out.slice()))
  }
}

onBeforeUnmount(() => {
  alive = false
  if (retryTimer) clearTimeout(retryTimer)
  io?.disconnect()
  resizer?.disconnect()
  if (scrollFrame) cancelAnimationFrame(scrollFrame)
  void task?.destroy()
})

// ── Edits ───────────────────────────────────────────────────────────────────
// Undo covers pages and marks. Form values stay outside it: each input has its own
// undo, and a snapshot per keystroke would bury the markup steps.
interface EditState { pages: PageSlot[], marks: PdfMark[] }
const history = shallowRef(createHistory<EditState>({ pages: [], marks: [] }))
const slots = computed(() => history.value.present.pages)
const marks = computed(() => history.value.present.marks)
const NONE: never[] = []
const marksBySource = computed(() => {
  const out = new Map<number, PdfMark[]>()
  for (const m of marks.value) out.set(m.page, [...(out.get(m.page) ?? []), m])
  return out
})

function commit(next: Partial<EditState>) {
  history.value = commitHistory(history.value, { ...history.value.present, ...next })
}
const undo = () => (history.value = undoHistory(history.value))
const redo = () => (history.value = redoHistory(history.value))

const tool = ref<PdfTool>('none')
const colors = ref({ highlight: HIGHLIGHT_COLORS[0]!, pen: PEN_COLORS[0]! })
const palette = computed(() => (tool.value === 'highlight' ? HIGHLIGHT_COLORS : PEN_COLORS))
const color = computed(() => (tool.value === 'highlight' ? colors.value.highlight : colors.value.pen))
function setColor(c: string) {
  if (tool.value === 'highlight') colors.value.highlight = c
  else colors.value.pen = c
}

const formFields = shallowRef<PdfFormField[]>([])
const formValues = ref<Record<string, PdfFormValue>>({})
const formOpen = ref(false)
const locked = ref(false)
let formRead: Promise<void> | null = null
const formDiff = computed(() => formChanges(formFields.value, formValues.value))
const active = computed(() => props.editing && !locked.value && tool.value !== 'none')

// pdf-lib only loads once someone edits: it finds the form, and whether the file can be
// written at all (an encrypted PDF can be shown but not saved back).
function prepareEditing() {
  formRead ??= props.loadBytes().then(readPdfForm).then((fields) => {
    formFields.value = fields
    formValues.value = Object.fromEntries(fields.map((f) => [f.name, f.value]))
  }, (err) => {
    locked.value = true
    emit('error', t(err instanceof PdfEditError && err.code === 'encrypted' ? 'files.pdf.error.encrypted' : 'files.pdf.error.uneditable'))
  })
}

function resetEdits() {
  history.value = createHistory({ pages: initialPages(doc.value?.numPages ?? 0), marks: [] })
  formValues.value = Object.fromEntries(formFields.value.map((f) => [f.name, f.value]))
  tool.value = 'none'
  formOpen.value = false
  if (props.compact) showThumbs.value = false
}

watch(() => props.editing, (on) => (on ? prepareEditing() : resetEdits()))
onMounted(() => props.editing && prepareEditing())

const dirty = computed(() => !!doc.value && hasEdits({ pages: slots.value, marks: marks.value, form: formDiff.value }, doc.value.numPages))
watch(dirty, (v) => emit('dirty', v))

async function exportFile() {
  const d = doc.value
  const edits = { pages: slots.value, marks: marks.value, form: formDiff.value }
  if (!d || !hasEdits(edits, d.numPages)) return null
  try {
    const out = await applyPdfEdits(await props.loadBytes(), edits)
    return { blob: new Blob([out as BlobPart], { type: 'application/pdf' }) }
  } catch (err) {
    throw new Error(t(err instanceof PdfEditError && err.code === 'encrypted' ? 'files.pdf.error.encrypted' : 'files.pdf.error.save'))
  }
}
defineExpose<FileFormatExpose>({ exportFile })

// ── Layout, zoom, current page ──────────────────────────────────────────────
const scroller = ref<HTMLElement | null>(null)
const box = ref({ width: 0, height: 0 })
const zoomMode = ref<ZoomMode>('auto')
const showThumbs = ref(!props.compact)
const current = ref(0)
const fitIndex = ref(0)
const gutter = computed(() => (props.compact ? 0 : 16))
const gap = computed(() => (props.compact ? 4 : 12))
const zoom = computed(() => {
  const slot = slots.value[fitIndex.value] ?? slots.value[0]
  const page = slot ? pageViewSize(geomOf(slot.source), CSS_UNITS, rotationOf(slot)) : { width: 0, height: 0 }
  return resolveZoom(zoomMode.value, page, box.value, { gutter: gutter.value, capAuto: !props.compact })
})
const scale = computed(() => zoom.value * CSS_UNITS)

const pageEls = new Map<number, HTMLElement>()
const near = ref(new Set<number>())
let io: IntersectionObserver | null = null
let resizer: ResizeObserver | null = null
let scrollFrame = 0

const pageEl = (index: number) => pageEls.get(slots.value[index]?.source ?? -1)

function trackPage(source: number, el: unknown) {
  const node = el instanceof HTMLElement ? el : null
  const prev = pageEls.get(source)
  if (prev === node) return
  if (prev) io?.unobserve(prev)
  if (node) {
    pageEls.set(source, node)
    io?.observe(node)
  } else {
    pageEls.delete(source)
  }
}

/** Run a layout change (zoom, sizes) and keep the same spot of the same page in view. */
async function keepPlace(change: () => void) {
  const sc = scroller.value
  const el = pageEl(current.value)
  const at = sc && el ? { index: current.value, frac: (sc.scrollTop - el.offsetTop) / Math.max(1, el.offsetHeight) } : null
  change()
  if (!at) return
  await nextTick()
  const next = pageEl(at.index)
  if (sc && next) sc.scrollTop = next.offsetTop + at.frac * next.offsetHeight
}

function setZoom(mode: ZoomMode | 'in' | 'out') {
  fitIndex.value = current.value
  const next: ZoomMode = mode === 'in' ? stepZoom(zoom.value, 1) : mode === 'out' ? stepZoom(zoom.value, -1) : mode
  void keepPlace(() => (zoomMode.value = next))
}

function onWheel(e: WheelEvent) {
  // Ctrl/⌘ + wheel, and a trackpad pinch (which browsers report the same way).
  if (!e.ctrlKey && !e.metaKey) return
  e.preventDefault()
  setZoom(clampZoom(Math.round(zoom.value * Math.exp(-e.deltaY * 0.01) * 100) / 100))
}

function updateCurrent() {
  scrollFrame = 0
  const sc = scroller.value
  if (!sc || !slots.value.length) return
  if (sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 2) return void (current.value = slots.value.length - 1)
  const probe = sc.scrollTop + sc.clientHeight / 3
  let lo = 0
  let hi = slots.value.length - 1
  let found = 0
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const el = pageEl(mid)
    if (el && el.offsetTop <= probe) {
      found = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  current.value = found
}
const onScroll = () => (scrollFrame ||= requestAnimationFrame(updateCurrent))

function goTo(index: number, offset = 0) {
  const el = pageEl(index)
  if (!el || !scroller.value) return
  scroller.value.scrollTop = el.offsetTop - gap.value + offset
  current.value = index
}

onMounted(() => {
  const sc = scroller.value
  if (!sc) return
  io = new IntersectionObserver((entries) => {
    const next = new Set(near.value)
    for (const e of entries) {
      const source = Number((e.target as HTMLElement).dataset.source)
      if (e.isIntersecting) next.add(source)
      else next.delete(source)
    }
    near.value = next
  }, { root: sc, rootMargin: '120% 0px' })
  for (const el of pageEls.values()) io.observe(el)
  resizer = new ResizeObserver(() => {
    const next = { width: sc.clientWidth, height: sc.clientHeight }
    if (next.width === box.value.width && next.height === box.value.height) return
    fitIndex.value = current.value
    void keepPlace(() => (box.value = next))
  })
  resizer.observe(sc)
})

// ── Page operations ─────────────────────────────────────────────────────────
function movePageTo(from: number, to: number) {
  commit({ pages: movePage(slots.value, from, to) })
  if (current.value === from) void nextTick(() => goTo(to))
}
const rotateAt = (index: number, delta: number) => commit({ pages: rotatePage(slots.value, index, delta) })
function removeAt(index: number) {
  const next = deletePage(slots.value, index)
  if (next !== slots.value) commit({ pages: next })
}
const addMark = (m: PdfMark) => commit({ marks: [...marks.value, m] })
const eraseMark = (id: string) => commit({ marks: marks.value.filter((m) => m.id !== id) })

// ── Search ──────────────────────────────────────────────────────────────────
const searchOpen = ref(false)
const search = usePdfSearch(slots, () => textOf)
const hitsBySource = computed(() => {
  const out = new Map<number, Array<{ rects: PdfRect[], active: boolean }>>()
  search.hits.value.forEach((h, i) => out.set(h.page, [...(out.get(h.page) ?? []), { rects: h.rects, active: i === search.index.value }]))
  return out
})

// Bring the current hit into view, a third of the way down.
watch(() => search.hits.value[search.index.value], (hit) => {
  const index = hit ? slots.value.findIndex((s) => s.source === hit.page) : -1
  const slot = slots.value[index]
  if (!hit || !slot || !hit.rects[0]) return
  const top = viewRectFromPdf(viewTransform(geomOf(slot.source), scale.value, rotationOf(slot)), hit.rects[0]).y
  goTo(index, top + gap.value - box.value.height / 3)
})

function toggleSearch() {
  searchOpen.value = !searchOpen.value
  if (!searchOpen.value) search.clear()
}

function onKeydown(e: KeyboardEvent) {
  if (!(e.ctrlKey || e.metaKey) || (e.target as HTMLElement | null)?.closest('input, textarea, [contenteditable="true"]')) return
  const key = e.key.toLowerCase()
  if (key === 'f' && !props.compact) {
    e.preventDefault()
    searchOpen.value = true
  } else if (props.editing && key === 'z') {
    e.preventDefault()
    if (e.shiftKey) redo()
    else undo()
  } else if (props.editing && key === 'y') {
    e.preventDefault()
    redo()
  }
}

const thumbsShown = computed(() => showThumbs.value && (!props.compact || props.editing) && !!doc.value)
</script>

<template>
  <div class="group/pdf relative flex h-full w-full min-h-0 flex-col bg-muted" @keydown="onKeydown">
    <PdfToolbar
      v-if="state === 'ready'"
      :compact="compact" :editing="editing" :page="current + 1" :page-count="slots.length"
      :zoom="zoom" :zoom-mode="zoomMode" :tool="tool" :color="color" :palette="palette"
      :can-undo="history.past.length > 0" :can-redo="history.future.length > 0"
      :has-form="formFields.length > 0" :form-open="formOpen" :thumbs="thumbsShown" :search-open="searchOpen" :locked="locked"
      @page="goTo($event - 1)" @zoom="setZoom" @tool="tool = $event" @color="setColor" @undo="undo" @redo="redo"
      @toggle-thumbs="showThumbs = !thumbsShown" @toggle-form="formOpen = !formOpen" @toggle-search="toggleSearch"
    />
    <PdfSearchBar
      v-if="searchOpen && !compact && state === 'ready'"
      v-model="search.query.value" :count="search.hits.value.length" :index="search.index.value" :busy="search.busy.value"
      @step="search.step" @close="toggleSearch"
    />
    <div class="relative flex min-h-0 flex-1">
      <aside
        v-if="thumbsShown && doc"
        class="w-[124px] shrink-0 border-e border-default bg-default"
        :class="compact ? 'absolute inset-y-0 start-0 z-20 shadow-lg' : ''"
      >
        <PdfThumbnails
          :doc="doc" :slots="slots" :geoms="geoms" :current="current" :editing="editing && !locked" :queue="queue"
          @go="goTo" @move="movePageTo" @rotate="rotateAt" @remove="removeAt"
        />
      </aside>
      <div
        ref="scroller"
        class="relative min-h-0 min-w-0 flex-1 overflow-auto outline-none [scrollbar-gutter:stable]"
        tabindex="0"
        :aria-label="t('files.pdf.document')"
        @scroll.passive="onScroll"
        @wheel="onWheel"
      >
        <div
          v-if="state === 'ready' && doc"
          class="mx-auto flex w-max min-w-full flex-col items-center"
          :style="{ gap: `${gap}px`, padding: `${gutter}px` }"
        >
          <div v-for="slot in slots" :key="slot.source" :ref="(el) => trackPage(slot.source, el)" :data-source="slot.source">
            <PdfPage
              :doc="doc" :source="slot.source" :geom="geomOf(slot.source)" :rotation="rotationOf(slot)" :scale="scale"
              :near="near.has(slot.source)" :queue="queue" :get-text="getText"
              :marks="marksBySource.get(slot.source) ?? NONE" :hits="hitsBySource.get(slot.source) ?? NONE"
              :tool="tool" :active="active" :color="color"
              @add="addMark" @erase="eraseMark"
            />
          </div>
        </div>
        <div v-else-if="state === 'loading'" class="absolute inset-0 flex items-center justify-center gap-2 text-xs text-muted">
          <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin" />
          {{ t('files.pdf.opening') }}
        </div>
        <div v-else class="absolute inset-0 flex flex-col items-center justify-center gap-2 px-4 text-center">
          <UIcon name="i-lucide-file-x" class="size-6 text-muted" />
          <p class="text-xs text-muted">{{ failure }}</p>
          <UButton
            v-if="retryable"
            size="xs"
            color="neutral"
            variant="outline"
            icon="i-lucide-rotate-cw"
            :label="t('files.pdf.retry')"
            @click="retry"
          />
        </div>
      </div>
      <div
        v-if="editing && formOpen && formFields.length"
        class="shrink-0 border-s border-default"
        :class="compact ? 'absolute inset-y-0 end-0 z-20 w-[min(18rem,100%)] shadow-lg' : 'w-72'"
      >
        <PdfFormPanel :fields="formFields" :values="formValues" @update="(name, v) => (formValues[name] = v)" @close="formOpen = false" />
      </div>
    </div>
  </div>
</template>
