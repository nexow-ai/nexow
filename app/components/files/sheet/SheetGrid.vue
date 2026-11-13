<script setup lang="ts">
// The spreadsheet grid. Only the cells in view are in the DOM: rows have one height and
// column edges are a prefix sum, so what's visible is arithmetic and a 100k-row sheet
// scrolls like a ten-row one. The headers are sticky inside the same scroller, so they
// ride the browser's own scrolling instead of chasing it from a scroll handler.
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import type { ContextMenuItem } from '@nuxt/ui'
import { MAX_COLS, MAX_ROWS, colName, normRange, type CellAddr } from '~/files/sheetAddress'
import { cellAlign, type SheetBook } from '~/files/sheetModel'
import { trackDrag, trackResize } from '~/files/sheetPointer'
import {
  cellBox, colAt, colOffsets, gridKeyAction, gridWindow, jumpTarget, sameWindow, scrollToShow, spillText,
  type CellRun, type GridWindow, type SheetDraft, type SheetSelection
} from '~/files/sheetView'

const props = defineProps<{
  book: SheetBook
  /** The book's version: the book itself isn't reactive. */
  version: number
  sheet: number
  editing: boolean
  compact: boolean
  selection: SheetSelection
  draft: SheetDraft | null
  draftInvalid: boolean
  menuItems: ContextMenuItem[][]
  /** Finish an open draft before the selection moves; false keeps it open (bad formula). */
  commitDraft: () => boolean
}>()

const emit = defineEmits<{
  'update:selection': [selection: SheetSelection]
  /** Start typing: a first character (Enter mode), or null for the cell's own text. */
  'start-edit': [text: string | null]
  'draft-input': [text: string]
  'draft-key': [event: KeyboardEvent]
  clear: []
  undo: []
  redo: []
  resize: [col: number, px: number]
}>()

const { t } = useI18n({ useScope: 'global' })

const HEAD_H = 22
const rowH = computed(() => (props.compact ? 22 : 24))
const scroller = ref<HTMLElement | null>(null)
const layer = ref<HTMLElement | null>(null)
const editor = ref<HTMLInputElement | null>(null)
const view = reactive({ top: 0, left: 0, width: 0, height: 0 })
/** How far past the data the user has moved (the grid grows to follow). */
const reach = reactive({ rows: 0, cols: 0 })
const preview = ref<{ c: number, w: number } | null>(null)

const extent = computed(() => {
  void props.version
  return props.book.extent(props.sheet)
})
const range = computed(() => normRange(props.selection.anchor, props.selection.focus))
const width = (c: number) => (preview.value?.c === c ? preview.value.w : props.book.colWidth(props.sheet, c))

const nRows = computed(() => Math.min(MAX_ROWS, Math.max(
  extent.value.rows + (props.editing ? 100 : 1),
  Math.ceil(view.height / rowH.value) + 1,
  reach.rows
)))
const offsets = computed(() => {
  void props.version
  let n = Math.min(MAX_COLS, Math.max(extent.value.cols + (props.editing ? 10 : 1), reach.cols, 26))
  let offs = colOffsets(n, width)
  while (offs[n]! < view.width && n < MAX_COLS) offs = colOffsets(n = Math.min(MAX_COLS, n + 10), width)
  return offs
})
const nCols = computed(() => offsets.value.length - 1)
const totalW = computed(() => offsets.value[nCols.value]!)
const totalH = computed(() => nRows.value * rowH.value)
const headW = computed(() => Math.max(32, String(nRows.value).length * 7 + 14))

const win = computed<GridWindow>((prev) => {
  const next = gridWindow(view, rowH.value, offsets.value, nRows.value)
  return sameWindow(prev, next) ? prev! : next
})

// The loops below key rows and columns by their slot in the window (r % count), not by
// r: a scroll then patches the elements it has rather than building new ones, which is
// most of what a big jump costs.
const cols = computed(() => {
  const out: number[] = []
  for (let c = win.value.c0; c <= win.value.c1; c++) out.push(c)
  return out
})

const rows = computed(() => {
  void props.version
  const { r0, r1, c0, c1 } = win.value
  const out = []
  for (let r = r0; r <= r1; r++) {
    const cells: Array<CellRun & { c: number, error: boolean, stale: boolean }> = []
    for (let c = c0; c <= c1; c++) {
      const cell = props.book.cell(props.sheet, r, c)
      cells.push({ c, w: width(c), text: cell ? props.book.text(props.sheet, r, c) : '', align: cellAlign(cell), spill: 0, error: cell?.t === 'e', stale: !!cell?.stale })
    }
    spillText(cells)
    out.push({ r, cells })
  }
  return out
})

const box = (r1: number, c1: number, r2 = r1, c2 = c1) => cellBox(offsets.value, rowH.value, nRows.value, r1, c1, r2, c2)

// Merged areas are drawn over their cells (render only; the cells stay in the model).
const merges = computed(() => {
  void props.version
  const { r0, r1, c0, c1 } = win.value
  return (props.book.sheets[props.sheet]?.merges ?? [])
    .filter((m) => m.e.r >= r0 && m.s.r <= r1 && m.e.c >= c0 && m.s.c <= c1)
    .map((m) => {
      const type = props.book.cell(props.sheet, m.s.r, m.s.c)?.t
      return { key: `${m.s.r}:${m.s.c}`, style: box(m.s.r, m.s.c, m.e.r, m.e.c), text: props.book.text(props.sheet, m.s.r, m.s.c), right: type === 'n' || type === 'd' }
    })
})

const selBox = computed(() => box(range.value.r1, range.value.c1, range.value.r2, range.value.c2))
const activeBox = computed(() => box(props.selection.anchor.r, props.selection.anchor.c))
const multi = computed(() => range.value.r1 !== range.value.r2 || range.value.c1 !== range.value.c2)
const editorStyle = computed(() => {
  const d = props.draft
  if (!d) return {}
  const b = box(d.r, d.c)
  return { ...b, width: `${Math.min(480, Math.max(parseFloat(b.width), d.text.length * 7.5 + 16))}px` }
})

// ── Selection and movement ───────────────────────────────────────────────────────────

function select(anchor: CellAddr, focus: CellAddr) {
  const s = props.selection
  if (s.anchor.r === anchor.r && s.anchor.c === anchor.c && s.focus.r === focus.r && s.focus.c === focus.c) return
  emit('update:selection', { anchor, focus })
}

/** Scroll a cell into view, growing the grid if it lies past the end. */
async function reveal(r: number, c: number) {
  if (r < MAX_ROWS - 1) reach.rows = Math.max(reach.rows, r + 2)
  if (c < MAX_COLS - 1) reach.cols = Math.max(reach.cols, c + 2)
  await nextTick()
  const el = scroller.value
  if (!el) return
  const cell = { x: offsets.value[Math.min(c, nCols.value - 1)]!, y: Math.min(r, nRows.value - 1) * rowH.value, w: width(c), h: rowH.value }
  const to = scrollToShow({ top: el.scrollTop, left: el.scrollLeft, width: el.clientWidth, height: el.clientHeight }, cell, { top: HEAD_H, left: headW.value })
  el.scrollTo(to.left, to.top)
}

function goTo(r: number, c: number, extend: boolean) {
  const to = { r: Math.min(MAX_ROWS - 1, Math.max(0, r)), c: Math.min(MAX_COLS - 1, Math.max(0, c)) }
  select(extend ? props.selection.anchor : to, to)
  void reveal(to.r, to.c)
}

function move(dr: number, dc: number, extend: boolean, jump: boolean) {
  let { r, c } = extend ? props.selection.focus : props.selection.anchor
  if (jump && dr) {
    r = jumpTarget((i) => !!props.book.cell(props.sheet, i, c), r, dr > 0 ? 1 : -1, Math.max(extent.value.rows - 1, r))
  } else if (jump && dc) {
    c = jumpTarget((i) => !!props.book.cell(props.sheet, r, i), c, dc > 0 ? 1 : -1, Math.max(extent.value.cols - 1, c))
  } else {
    r += dr
    c += dc
  }
  goTo(r, c, extend)
}

function onKey(e: KeyboardEvent) {
  if (e.target !== scroller.value || e.isComposing) return
  const a = gridKeyAction(e, props.editing, Math.max(1, Math.floor(view.height / rowH.value) - 1))
  if (!a) return
  e.preventDefault()
  const { anchor, focus } = props.selection
  if (a.kind === 'move') move(a.dr, a.dc, a.extend, a.jump)
  else if (a.kind === 'home') goTo(a.top ? 0 : (a.extend ? focus : anchor).r, 0, a.extend)
  else if (a.kind === 'end') goTo(extent.value.rows - 1, extent.value.cols - 1, a.extend)
  else if (a.kind === 'edit') emit('start-edit', a.text)
  else if (a.kind === 'selectAll') selectAll()
  else if (a.kind === 'collapse') select(anchor, anchor)
  else if (a.kind === 'clear') emit('clear')
  else if (a.kind === 'undo') emit('undo')
  else emit('redo')
}

// ── Pointer ──────────────────────────────────────────────────────────────────────────

/** Pointer position in the cell layer's own pixels (the app root may be zoomed). */
function layerPoint(e: { clientX: number, clientY: number }) {
  const el = layer.value!
  const rect = el.getBoundingClientRect()
  return {
    x: (e.clientX - rect.left) * (el.offsetWidth ? el.offsetWidth / rect.width : 1),
    y: (e.clientY - rect.top) * (el.offsetHeight ? el.offsetHeight / rect.height : 1)
  }
}
function cellAt(e: { clientX: number, clientY: number }): CellAddr {
  const p = layerPoint(e)
  return { r: Math.min(nRows.value - 1, Math.max(0, Math.floor(p.y / rowH.value))), c: colAt(offsets.value, p.x) }
}

type DragKind = 'cells' | 'cols' | 'rows'
let stopDrag: (() => void) | null = null
let lastDown = { time: 0, r: -1, c: -1 }
let touch: { x: number, y: number, at: CellAddr } | null = null

function startDrag(kind: DragKind, e: PointerEvent) {
  stopDrag?.()
  stopDrag = trackDrag(e, {
    scroller: scroller.value!,
    inset: () => ({ top: HEAD_H, left: headW.value }),
    axis: kind === 'cols' ? 'x' : kind === 'rows' ? 'y' : 'both',
    onPoint: (x, y) => {
      const at = cellAt({ clientX: x, clientY: y })
      select(props.selection.anchor, kind === 'cols' ? { r: MAX_ROWS - 1, c: at.c } : kind === 'rows' ? { r: at.r, c: MAX_COLS - 1 } : at)
    }
  })
}

function press(at: CellAddr, anchor: CellAddr, focus: CellAddr) {
  const now = Date.now()
  const double = now - lastDown.time < 400 && lastDown.r === at.r && lastDown.c === at.c
  lastDown = { time: double ? 0 : now, r: at.r, c: at.c }
  select(anchor, focus)
  if (double && props.editing) emit('start-edit', null)
}

function onCellDown(e: PointerEvent) {
  if (e.target === editor.value || e.button !== 0) return
  if (props.draft && !props.commitDraft()) return
  const at = cellAt(e)
  // A finger scrolls; a tap that didn't move selects (on pointerup).
  if (e.pointerType === 'touch') {
    touch = { x: e.clientX, y: e.clientY, at }
    return
  }
  e.preventDefault()
  scroller.value?.focus({ preventScroll: true })
  press(at, e.shiftKey ? props.selection.anchor : at, at)
  startDrag('cells', e)
}
function selectAll() {
  if (props.draft && !props.commitDraft()) return
  scroller.value?.focus({ preventScroll: true })
  select({ r: 0, c: 0 }, { r: MAX_ROWS - 1, c: MAX_COLS - 1 })
}

function onCellUp(e: PointerEvent) {
  if (!touch || e.pointerType !== 'touch') return
  const moved = Math.hypot(e.clientX - touch.x, e.clientY - touch.y) > 8
  if (!moved) press(touch.at, touch.at, touch.at)
  touch = null
}

function onHeadDown(kind: 'cols' | 'rows', e: PointerEvent) {
  if (e.button !== 0 || (props.draft && !props.commitDraft())) return
  e.preventDefault()
  scroller.value?.focus({ preventScroll: true })
  const at = cellAt(e)
  const anchor = e.shiftKey ? props.selection.anchor : at
  if (kind === 'cols') select({ r: 0, c: anchor.c }, { r: MAX_ROWS - 1, c: at.c })
  else select({ r: anchor.r, c: 0 }, { r: at.r, c: MAX_COLS - 1 })
  if (e.pointerType !== 'touch') startDrag(kind, e)
}

/** Right-click outside the selection selects what's under the pointer first. */
function onMenu(e: MouseEvent, kind: 'cells' | 'cols' | 'rows') {
  const at = cellAt(e)
  const g = range.value
  const inside = kind === 'cols' ? at.c >= g.c1 && at.c <= g.c2 && g.r1 === 0 && g.r2 === MAX_ROWS - 1
    : kind === 'rows' ? at.r >= g.r1 && at.r <= g.r2 && g.c1 === 0 && g.c2 === MAX_COLS - 1
      : at.r >= g.r1 && at.r <= g.r2 && at.c >= g.c1 && at.c <= g.c2
  if (inside) return
  if (kind === 'cols') select({ r: 0, c: at.c }, { r: MAX_ROWS - 1, c: at.c })
  else if (kind === 'rows') select({ r: at.r, c: 0 }, { r: at.r, c: MAX_COLS - 1 })
  else select(at, at)
}

function onResizeDown(c: number, e: PointerEvent) {
  e.preventDefault()
  e.stopPropagation()
  const el = layer.value!
  const start = width(c)
  const scale = el.offsetWidth ? el.getBoundingClientRect().width / el.offsetWidth : 1
  trackResize(e, start, scale, (w) => (preview.value = { c, w }), (w) => {
    preview.value = null
    if (w !== start) emit('resize', c, w)
  })
}

// ── Scroll, size, focus ──────────────────────────────────────────────────────────────

let frame = 0
function sync() {
  const el = scroller.value
  if (!el) return
  view.top = el.scrollTop
  view.left = el.scrollLeft
  view.width = Math.max(0, el.clientWidth - headW.value)
  view.height = Math.max(0, el.clientHeight - HEAD_H)
}
function onScroll() {
  if (!frame) frame = requestAnimationFrame(() => {
    frame = 0
    sync()
  })
}

let observer: ResizeObserver | null = null
onMounted(() => {
  sync()
  observer = new ResizeObserver(sync)
  if (scroller.value) observer.observe(scroller.value)
})
onBeforeUnmount(() => {
  observer?.disconnect()
  cancelAnimationFrame(frame)
  stopDrag?.()
})

watch(() => props.sheet, () => {
  reach.rows = 0
  reach.cols = 0
  if (scroller.value) scroller.value.scrollTo(0, 0)
})

// Typing in between means the next click on the same cell is a new first click.
watch(() => props.draft, () => (lastDown = { time: 0, r: -1, c: -1 }))

// The in-cell editor takes focus when a draft opens in the cell.
watch(() => (props.draft?.origin === 'cell' ? `${props.draft.r}:${props.draft.c}` : ''), async (key) => {
  if (!key) return
  await nextTick()
  const el = editor.value
  if (!el) return
  el.focus({ preventScroll: true })
  el.setSelectionRange(el.value.length, el.value.length)
})

function focus() {
  scroller.value?.focus({ preventScroll: true })
}

defineExpose({ focus, reveal })
</script>

<template>
  <UContextMenu :items="menuItems" :disabled="!menuItems.length">
    <div
      ref="scroller"
      class="sheet-grid relative h-full w-full overflow-auto overscroll-contain bg-default outline-none select-none"
      :class="compact ? 'text-[11px]' : 'text-xs'"
      tabindex="0"
      role="grid"
      :aria-label="t('files.sheet.grid')"
      :aria-rowcount="nRows"
      :aria-colcount="nCols"
      @scroll.passive="onScroll"
      @keydown="onKey"
    >
      <div class="relative" :style="{ width: `${totalW + headW}px`, height: `${totalH + HEAD_H}px` }">
        <!-- Column letters (sticky top), with the corner (sticky left) over them. Header
             backgrounds stay opaque (a tint is mixed, not layered): cells scroll beneath. -->
        <div class="sticky top-0 z-20 flex" :style="{ height: `${HEAD_H}px`, width: `${totalW + headW}px` }">
          <div
            class="sticky left-0 z-10 shrink-0 border-b border-r border-default bg-elevated"
            :style="{ width: `${headW}px` }"
            @pointerdown.prevent="selectAll"
          />
          <div class="relative h-full flex-1" @pointerdown="onHeadDown('cols', $event)" @contextmenu="onMenu($event, 'cols')">
            <div
              v-for="c in cols"
              :key="c % cols.length"
              class="absolute top-0 flex h-full items-center justify-center border-b border-r border-default text-[11px]"
              :class="c >= range.c1 && c <= range.c2 ? 'bg-[color-mix(in_oklch,var(--ui-primary)_16%,var(--ui-bg-elevated))] font-medium text-primary' : 'bg-elevated text-muted'"
              :style="{ left: `${offsets[c]}px`, width: `${width(c)}px` }"
            >
              {{ width(c) > 12 ? colName(c) : '' }}
              <div
                v-if="editing"
                class="absolute -right-1 top-0 z-10 h-full w-2 cursor-col-resize touch-none hover:bg-primary/40"
                @pointerdown="onResizeDown(c, $event)"
              />
            </div>
          </div>
        </div>

        <!-- Row numbers (sticky left). -->
        <div
          class="sticky left-0 z-10"
          :style="{ width: `${headW}px`, height: `${totalH}px` }"
          @pointerdown="onHeadDown('rows', $event)"
          @contextmenu="onMenu($event, 'rows')"
        >
          <div
            v-for="row in rows"
            :key="row.r % rows.length"
            class="absolute left-0 flex items-center justify-end border-b border-r border-default pe-1.5 text-[11px] tabular-nums"
            :class="row.r >= range.r1 && row.r <= range.r2 ? 'bg-[color-mix(in_oklch,var(--ui-primary)_16%,var(--ui-bg-elevated))] font-medium text-primary' : 'bg-elevated text-muted'"
            :style="{ top: `${row.r * rowH}px`, height: `${rowH}px`, width: `${headW}px` }"
          >
            {{ row.r + 1 }}
          </div>
        </div>

        <div
          ref="layer"
          class="absolute"
          :style="{ left: `${headW}px`, top: `${HEAD_H}px`, width: `${totalW}px`, height: `${totalH}px` }"
          @pointerdown="onCellDown"
          @pointerup="onCellUp"
          @contextmenu="onMenu($event, 'cells')"
        >
          <div
            v-for="row in rows"
            :key="row.r % rows.length"
            class="absolute flex"
            :style="{ top: `${row.r * rowH}px`, left: `${offsets[win.c0]}px`, height: `${rowH}px` }"
          >
            <div
              v-for="cell in row.cells"
              :key="cell.c % row.cells.length"
              class="relative h-full shrink-0 overflow-hidden border-b border-r border-default"
              :style="{ width: `${cell.w}px` }"
            >
              <span
                v-if="cell.text"
                class="pointer-events-none absolute inset-y-0 left-0 z-[1] flex items-center whitespace-pre px-1"
                :class="[
                  cell.align === 'right' ? 'justify-end' : cell.align === 'center' ? 'justify-center' : 'justify-start',
                  cell.error ? 'text-error' : 'text-default'
                ]"
                :style="{ width: `${cell.spill || cell.w}px` }"
              >{{ cell.text }}</span>
              <span
                v-if="cell.stale"
                class="pointer-events-none absolute right-0 top-0 size-0 border-l-[6px] border-t-[6px] border-l-transparent border-t-warning"
              />
            </div>
          </div>

          <div
            v-for="m in merges"
            :key="m.key"
            class="pointer-events-none absolute z-[2] flex items-center overflow-hidden whitespace-pre border-b border-r border-default bg-default px-1"
            :class="m.right ? 'justify-end' : 'justify-center'"
            :style="m.style"
          >
            {{ m.text }}
          </div>

          <div v-if="multi" class="pointer-events-none absolute z-[3] border border-primary bg-primary/10" :style="selBox" />
          <div class="pointer-events-none absolute z-[4] border-2 border-primary" :style="activeBox" />

          <input
            v-if="draft"
            ref="editor"
            :value="draft.text"
            class="absolute z-[5] border-2 bg-default px-1 font-mono text-default shadow-md outline-none"
            :class="draftInvalid ? 'border-error' : 'border-primary'"
            :style="editorStyle"
            spellcheck="false"
            autocomplete="off"
            :aria-label="t('files.sheet.contents')"
            @input="emit('draft-input', ($event.target as HTMLInputElement).value)"
            @keydown="emit('draft-key', $event)"
          >
        </div>
      </div>
    </div>
  </UContextMenu>
</template>
