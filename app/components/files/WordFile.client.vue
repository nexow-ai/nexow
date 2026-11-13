<script setup lang="ts">
// A Word (.docx) file. Viewing draws the real pages with docx-preview — Word's fonts,
// spacing, tables, headers and footers — scaled to fit the box. Editing goes through
// mammoth's HTML of the document into Nuxt UI's editor, and Save writes the editor's
// content back to .docx (~/files/docxConvert). That round trip can't keep everything Word
// can express, so the first Save of an editing session says what THIS file will lose
// (~/files/docxInspect) and waits for "Save anyway" — once, not on every save.
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useId, watch } from 'vue'
import type { AssetPointer } from '~/widgets/assets'
import type { FileExport } from '~/files/editor'
import { tiptapToDocx, type PlacedImage, type TiptapNode } from '~/files/docxConvert'
import { MAMMOTH_STYLE_MAP, inspectDocx, type DocxInspection } from '~/files/docxInspect'

// Tiptap and the toolbar load only when someone edits.
const WordEditor = defineAsyncComponent(() => import('./word/WordEditor.vue'))

const props = withDefaults(defineProps<{
  pointer: AssetPointer
  url: string | null
  loadBytes: () => Promise<ArrayBuffer>
  editing: boolean
  compact?: boolean
}>(), { compact: false })

const emit = defineEmits<{
  dirty: [dirty: boolean]
  error: [message: string]
}>()

const { t } = useI18n({ useScope: 'global' })

// ── View ──────────────────────────────────────────────────────────────────────────────

const scroller = ref<HTMLElement | null>(null)
const pagesEl = ref<HTMLElement | null>(null)
const styleEl = ref<HTMLElement | null>(null)
const viewState = ref<'loading' | 'ready' | 'error'>('loading')
const naturalWidth = ref(0)
const boxWidth = ref(0)
/** null: fit the page width to the box (never past 100%). */
const zoom = ref<number | null>(null)
const ZOOM_STEPS = [0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2]

// docx-preview writes the document's CSS against this class, so it is unique per viewer:
// two open documents' styles (and list counters) must never apply to each other.
const docClass = `nxdocx-${useId().replace(/[^\w-]/g, '')}`
const pad = computed(() => (props.compact ? 8 : 16))
const fit = computed(() => (naturalWidth.value && boxWidth.value ? Math.min(1, boxWidth.value / naturalWidth.value) : 1))
const scale = computed(() => zoom.value ?? fit.value)

let disposed = false
let resize: ResizeObserver | null = null

const SAFE_HREF = /^(https?:|mailto:|tel:)/i

// The document's links are its author's: only web/mail/phone links stay clickable (in a
// new tab), and in-document anchors scroll the pages instead of changing the app's URL.
function tameLinks(root: HTMLElement) {
  for (const a of root.querySelectorAll<HTMLAnchorElement>('a[href]')) {
    const href = a.getAttribute('href') ?? ''
    if (href.startsWith('#')) continue
    if (SAFE_HREF.test(href)) {
      a.target = '_blank'
      a.rel = 'noopener noreferrer'
    } else {
      a.removeAttribute('href')
    }
  }
}

function onPagesClick(e: MouseEvent) {
  const a = (e.target as HTMLElement | null)?.closest?.('a[href^="#"]')
  if (!a || !pagesEl.value) return
  e.preventDefault()
  const id = decodeURIComponent(a.getAttribute('href')!.slice(1))
  const target = [...pagesEl.value.querySelectorAll<HTMLElement>('[id], [name]')]
    .find((el) => el.id === id || el.getAttribute('name') === id)
  target?.scrollIntoView({ block: 'start', behavior: 'smooth' })
}

function measure() {
  let widest = 0
  for (const s of pagesEl.value?.querySelectorAll<HTMLElement>(`section.${docClass}`) ?? []) {
    widest = Math.max(widest, s.offsetWidth)
  }
  naturalWidth.value = widest ? widest + 2 * pad.value : 0
}

function zoomBy(dir: 1 | -1) {
  const now = scale.value
  const next = dir > 0
    ? ZOOM_STEPS.find((s) => s > now + 0.01)
    : [...ZOOM_STEPS].reverse().find((s) => s < now - 0.01)
  if (next) zoom.value = next
}

onMounted(async () => {
  if (scroller.value) {
    resize = new ResizeObserver(() => {
      // Hidden while editing (width 0): keep the last width so the fit doesn't jump. A file
      // opened straight into the editor rendered its pages hidden, so measure them now.
      const w = scroller.value?.clientWidth ?? 0
      if (!w) return
      boxWidth.value = w
      if (!naturalWidth.value && viewState.value === 'ready') measure()
    })
    resize.observe(scroller.value)
  }
  try {
    const [{ renderAsync }, bytes] = await Promise.all([import('docx-preview'), props.loadBytes()])
    if (disposed || !pagesEl.value || !styleEl.value) return
    await renderAsync(bytes, pagesEl.value, styleEl.value, {
      className: docClass,
      inWrapper: true,
      breakPages: true,
      // Embedded fonts would be global @font-face rules; the system's fonts stand in.
      ignoreFonts: true,
      renderHeaders: true,
      renderFooters: true,
      renderFootnotes: true,
      renderEndnotes: true,
      renderComments: false,
      renderChanges: false,
      // Data URLs, not blob: URLs nobody would ever revoke.
      useBase64URL: true
    })
    if (disposed || !pagesEl.value) return
    tameLinks(pagesEl.value)
    measure()
    viewState.value = 'ready'
  } catch {
    if (disposed) return
    viewState.value = 'error'
    emit('error', t('files.word.error.open'))
  }
})

// ── Edit ──────────────────────────────────────────────────────────────────────────────

const editState = ref<'idle' | 'loading' | 'ready' | 'error'>('idle')
const html = ref('')
/** mammoth's conversion warnings, deduplicated. */
const notes = ref<string[]>([])
const inspection = shallowRef<DocxInspection | null>(null)
const editorView = ref<{ getJSON: () => TiptapNode | null } | null>(null)
const dirty = ref(false)
const confirming = ref(false)
const saveAnywayBtn = ref<{ $el?: HTMLElement } | null>(null)
let acknowledged = false
let resolveConfirm: ((ok: boolean) => void) | null = null
let editGeneration = 0

const losses = computed(() => inspection.value?.losses ?? [])
const needsConfirm = computed(() => losses.value.length > 0 || notes.value.length > 0)

function setDirty(v: boolean) {
  if (dirty.value === v) return
  dirty.value = v
  emit('dirty', v)
}

async function openEditor() {
  const mine = ++editGeneration
  editState.value = 'loading'
  try {
    const [mod, bytes] = await Promise.all([import('mammoth'), props.loadBytes()])
    // CommonJS: the module object or its default, depending on the bundler's interop.
    const mammoth = mod.default ?? mod
    const result = await mammoth.convertToHtml({ arrayBuffer: bytes }, { styleMap: MAMMOTH_STYLE_MAP })
    const inspected = await inspectDocx(await props.loadBytes(), result.value)
    if (mine !== editGeneration) return
    html.value = result.value || '<p></p>'
    notes.value = [...new Set(result.messages.map((m) => m.message))]
    inspection.value = inspected
    editState.value = 'ready'
  } catch {
    if (mine !== editGeneration) return
    editState.value = 'error'
    emit('error', t('files.word.error.convert'))
  }
}

function settleConfirm(ok: boolean) {
  confirming.value = false
  const resolve = resolveConfirm
  resolveConfirm = null
  resolve?.(ok)
}

function askToSave(): Promise<boolean> {
  settleConfirm(false)
  confirming.value = true
  void nextTick(() => saveAnywayBtn.value?.$el?.focus())
  return new Promise((resolve) => { resolveConfirm = resolve })
}

// Discard (or a save landing) ends the session: drop the edits, show the stored file.
function closeEditor() {
  editGeneration++
  settleConfirm(false)
  acknowledged = false
  editState.value = 'idle'
  html.value = ''
  notes.value = []
  inspection.value = null
  setDirty(false)
}

watch(() => props.editing, (on) => {
  if (on) void openEditor()
  else closeEditor()
}, { immediate: true })

/** A picture docx can't embed as it is (WebP, SVG, a pasted web image), redrawn as a PNG. */
async function rasterize(src: string): Promise<PlacedImage | null> {
  try {
    const img = new Image()
    if (/^https?:/i.test(src)) img.crossOrigin = 'anonymous'
    img.src = src
    await img.decode()
    const shrink = Math.min(1, 4096 / Math.max(img.naturalWidth || 1, img.naturalHeight || 1))
    const width = Math.max(1, Math.round((img.naturalWidth || 300) * shrink))
    const height = Math.max(1, Math.round((img.naturalHeight || 150) * shrink))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    canvas.getContext('2d')?.drawImage(img, 0, 0, width, height)
    const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
    return png ? { type: 'png', data: new Uint8Array(await png.arrayBuffer()), width, height } : null
  } catch {
    return null
  }
}

async function exportFile(): Promise<FileExport | null> {
  if (editState.value !== 'ready' || !editorView.value) throw new Error(t('files.word.error.notReady'))
  if (!dirty.value) return null
  if (!acknowledged && needsConfirm.value) {
    if (!await askToSave()) throw new Error(t('files.word.notSaved'))
    acknowledged = true
  }
  const json = editorView.value?.getJSON()
  if (!json) throw new Error(t('files.word.error.notReady'))
  try {
    const blob = await tiptapToDocx(json, { baseline: inspection.value?.baseline, resolveImage: rasterize })
    return { blob }
  } catch {
    throw new Error(t('files.word.error.save'))
  }
}

onBeforeUnmount(() => {
  disposed = true
  resize?.disconnect()
  settleConfirm(false)
})

defineExpose({ exportFile })
</script>

<template>
  <div class="relative flex h-full w-full min-h-0 flex-col">
    <!-- The one-time "this file will be simplified" check before the first save. -->
    <div
      v-if="editing && confirming"
      role="alertdialog"
      aria-labelledby="word-fidelity-title"
      class="shrink-0 border-b border-default bg-warning/10 px-3 py-2.5"
      @keydown.esc="settleConfirm(false)"
    >
      <div class="flex items-start gap-2">
        <UIcon name="i-lucide-triangle-alert" class="mt-0.5 size-4 shrink-0 text-warning" />
        <div class="min-w-0 flex-1 space-y-1.5">
          <p id="word-fidelity-title" class="text-sm font-medium text-highlighted">{{ t('files.word.fidelity.title') }}</p>
          <p class="text-xs text-muted">
            {{ losses.length ? t('files.word.fidelity.body') : t('files.word.fidelity.bodyGeneric') }}
          </p>
          <ul v-if="losses.length" class="flex flex-wrap gap-1">
            <li v-for="l in losses" :key="l" class="rounded bg-elevated px-1.5 py-0.5 text-[11px] text-default">
              {{ t(`files.word.fidelity.loss.${l}`) }}
            </li>
          </ul>
          <p class="text-xs text-dimmed">{{ t('files.word.fidelity.history') }}</p>
          <details v-if="notes.length" class="text-xs text-muted">
            <summary class="cursor-pointer select-none">{{ t('files.word.fidelity.details', { count: notes.length }) }}</summary>
            <ul class="mt-1 max-h-24 list-disc space-y-0.5 overflow-y-auto ps-4">
              <li v-for="n in notes.slice(0, 30)" :key="n" class="break-words">{{ n }}</li>
            </ul>
          </details>
        </div>
      </div>
      <div class="mt-2 flex justify-end gap-2">
        <UButton size="sm" color="neutral" variant="ghost" :label="t('files.word.fidelity.keepEditing')" @click="settleConfirm(false)" />
        <UButton ref="saveAnywayBtn" size="sm" color="warning" icon="i-lucide-check" :label="t('files.word.fidelity.saveAnyway')" @click="settleConfirm(true)" />
      </div>
    </div>

    <div class="relative min-h-0 flex-1">
      <!-- The pages stay rendered while editing, so Discard shows them again at once. -->
      <div v-show="!editing" ref="scroller" class="absolute inset-0 overflow-auto bg-muted">
        <div ref="styleEl" hidden />
        <div
          ref="pagesEl"
          class="word-pages"
          :style="{ zoom: scale, '--word-pad': `${pad}px` }"
          @click="onPagesClick"
        />
        <div v-if="viewState === 'loading'" class="absolute inset-0 flex items-center justify-center gap-2 text-xs text-muted">
          <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin" />
          {{ t('files.word.loading') }}
        </div>
        <div v-else-if="viewState === 'error'" class="absolute inset-0 flex flex-col items-center justify-center gap-2 px-4 text-center">
          <UIcon name="i-lucide-file-x" class="size-6 text-muted" />
          <p class="text-xs text-muted">{{ t('files.word.error.open') }}</p>
        </div>
      </div>

      <div
        v-if="!editing && !compact && viewState === 'ready'"
        class="absolute bottom-3 end-3 flex items-center gap-0.5 rounded-full border border-default bg-default/95 p-0.5 shadow-sm backdrop-blur"
      >
        <UTooltip :text="t('files.word.zoomOut')">
          <UButton size="sm" color="neutral" variant="ghost" icon="i-lucide-minus" class="rounded-full" :aria-label="t('files.word.zoomOut')" @click="zoomBy(-1)" />
        </UTooltip>
        <UTooltip :text="t('files.word.zoomFit')">
          <UButton size="sm" color="neutral" variant="ghost" class="min-w-14 justify-center rounded-full tabular-nums" :label="`${Math.round(scale * 100)}%`" @click="zoom = null" />
        </UTooltip>
        <UTooltip :text="t('files.word.zoomIn')">
          <UButton size="sm" color="neutral" variant="ghost" icon="i-lucide-plus" class="rounded-full" :aria-label="t('files.word.zoomIn')" @click="zoomBy(1)" />
        </UTooltip>
      </div>

      <template v-if="editing">
        <div v-if="editState === 'loading'" class="absolute inset-0 flex items-center justify-center gap-2 text-xs text-muted">
          <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin" />
          {{ t('files.word.preparing') }}
        </div>
        <div v-else-if="editState === 'error'" class="absolute inset-0 flex flex-col items-center justify-center gap-2 px-4 text-center">
          <UIcon name="i-lucide-file-x" class="size-6 text-muted" />
          <p class="text-xs text-muted">{{ t('files.word.error.convert') }}</p>
        </div>
        <WordEditor
          v-else-if="editState === 'ready'"
          ref="editorView"
          :html="html"
          :compact="compact"
          class="absolute inset-0"
          @dirty="setDirty"
        />
      </template>
    </div>
  </div>
</template>

<style scoped>
/* docx-preview's wrapper and pages, restyled to sit in the app: no grey slab, the page
   shadow of the rest of the UI, and a wrapper that grows with zoom instead of centring
   pages off the left edge where they can't be scrolled to. */
.word-pages > :deep(div) {
  width: max-content;
  min-width: 100%;
  padding: var(--word-pad) var(--word-pad) 0 !important;
  background: transparent !important;
}
.word-pages > :deep(div > section) {
  margin-bottom: var(--word-pad) !important;
  box-shadow: 0 1px 4px rgb(0 0 0 / 0.25) !important;
}
</style>
