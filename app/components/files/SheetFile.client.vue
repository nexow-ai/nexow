<script setup lang="ts">
// An Excel workbook (.xlsx, .xls) or a CSV file. SheetJS reads it (loaded on first use),
// a virtualized grid shows it, and editing changes cells, rows, columns and sheets in
// ~/files/sheetModel, which recalculates formulas with its own evaluator
// (~/files/sheetFormula). Save writes the workbook back with SheetJS: an .xls becomes an
// .xlsx, and a CSV stays a CSV, so only its first sheet survives.
import { computed, markRaw, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import type { ContextMenuItem } from '@nuxt/ui'
import type { AssetPointer } from '~/widgets/assets'
import type { FileExport } from '~/files/editor'
import { MAX_COLS, MAX_ROWS, cellName, normRange, parseRangeName, sheetNameProblem } from '~/files/sheetAddress'
import { SHEET_READ_OPTS, SheetBook, cellEditText, parseInput, saveFormat, type Restructure } from '~/files/sheetModel'
import { parseTsv, toTsv, type SheetDraft, type SheetSelection } from '~/files/sheetView'
import { notify } from '~/utils/notify'
import SheetFormulaBar from './sheet/SheetFormulaBar.vue'
import SheetGrid from './sheet/SheetGrid.vue'
import SheetTabs from './sheet/SheetTabs.vue'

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

type Xlsx = typeof import('xlsx')
let xlsx: Xlsx | null = null

const root = ref<HTMLElement | null>(null)
const grid = ref<InstanceType<typeof SheetGrid> | null>(null)
const book = shallowRef<SheetBook | null>(null)
/** Bumped on every change: the book is a plain object, not reactive. */
const version = ref(0)
const state = ref<'loading' | 'ready' | 'error'>('loading')
const sheet = ref(0)
const A1 = (): SheetSelection => ({ anchor: { r: 0, c: 0 }, focus: { r: 0, c: 0 } })
const selection = ref<SheetSelection>(A1())
const draft = ref<SheetDraft | null>(null)
const draftInvalid = ref(false)
/** The book as loaded, taken before the first change of an editing session (Discard). */
let initial: ReturnType<SheetBook['snapshot']> | null = null
/** Each sheet's selection, by sheet id, for switching back. */
const remembered = new Map<number, SheetSelection>()

onMounted(async () => {
  try {
    const [mod, bytes] = await Promise.all([import('xlsx'), props.loadBytes()])
    const XLSX = ('read' in mod ? mod : (mod as { default: Xlsx }).default) as Xlsx
    xlsx = XLSX
    const csv = props.pointer.ext === 'csv'
    // A CSV is text: decode it as UTF-8 here rather than let SheetJS guess a code page.
    const wb = csv
      ? XLSX.read(new TextDecoder().decode(bytes), { ...SHEET_READ_OPTS, type: 'string' })
      : XLSX.read(bytes, SHEET_READ_OPTS)
    const b = markRaw(SheetBook.fromWorkbook(wb, { format: XLSX.SSF.format, csv }))
    book.value = b
    sheet.value = Math.max(0, b.sheets.findIndex((s) => !s.hidden))
    state.value = 'ready'
  } catch (err) {
    console.error('[nexow] spreadsheet: could not read', err)
    state.value = 'error'
    emit('error', t('files.sheet.openError'))
  }
})

// ── State shared by the bar, the grid and the tabs ───────────────────────────────────

const range = computed(() => normRange(selection.value.anchor, selection.value.focus))
const current = computed(() => {
  void version.value
  const { r, c } = selection.value.anchor
  return book.value?.cell(sheet.value, r, c)
})
const barText = computed(() => draft.value?.text ?? cellEditText(current.value))
const tabs = computed(() => {
  void version.value
  return (book.value?.sheets ?? [])
    .map((s, index) => ({ index, name: s.name, hidden: s.hidden }))
    .filter((s) => !s.hidden || s.index === sheet.value)
})
const sheetCount = computed(() => {
  void version.value
  return book.value?.sheets.length ?? 0
})
const csvWarning = computed(() => props.editing && props.pointer.ext === 'csv' && sheetCount.value > 1)
const history = computed(() => {
  void version.value
  return { undo: !!book.value?.canUndo, redo: !!book.value?.canRedo }
})

function draftChanged(): boolean {
  const d = draft.value
  return !!d && !!book.value && d.text !== cellEditText(book.value.cell(sheet.value, d.r, d.c))
}

/** The shown sheet by id, so an undo that adds or removes a sheet before it keeps it. */
let shownId = 0
watch([sheet, book], () => (shownId = book.value?.sheets[sheet.value]?.id ?? 0), { immediate: true, flush: 'sync' })

function changed() {
  version.value++
  const b = book.value
  if (b) {
    const i = b.sheets.findIndex((s) => s.id === shownId)
    sheet.value = i >= 0 ? i : Math.min(sheet.value, b.sheets.length - 1)
  }
  emit('dirty', !!b?.dirty || draftChanged())
}

/** Every change goes through here: the first one of a session keeps the loaded book. */
function mutate(fn: (b: SheetBook) => void) {
  const b = book.value
  if (!b || !props.editing) return
  initial ??= b.snapshot()
  fn(b)
  changed()
}

// Discard (editing turned off without a save): back to the file as stored.
watch(() => props.editing, (on) => {
  if (on) return
  draft.value = null
  draftInvalid.value = false
  if (book.value && initial) book.value.reset(initial)
  initial = null
  changed()
})

// ── Typing into cells ────────────────────────────────────────────────────────────────

function startDraft(text: string | null, origin: 'cell' | 'bar') {
  const b = book.value
  if (!b || !props.editing) return
  if (draft.value) {
    if (origin === 'bar') draft.value = { ...draft.value, origin, mode: 'edit' }
    return
  }
  const { r, c } = selection.value.anchor
  draft.value = { r, c, text: text ?? cellEditText(b.cell(sheet.value, r, c)), mode: text === null || origin === 'bar' ? 'edit' : 'enter', origin }
  draftInvalid.value = false
  emit('dirty', !!b.dirty || draftChanged())
}

function onDraftInput(text: string) {
  if (!draft.value) startDraft(text, 'bar')
  else draft.value = { ...draft.value, text }
  draftInvalid.value = false
  emit('dirty', !!book.value?.dirty || draftChanged())
}

function goTo(r: number, c: number) {
  const to = { r: Math.min(MAX_ROWS - 1, Math.max(0, r)), c: Math.min(MAX_COLS - 1, Math.max(0, c)) }
  selection.value = { anchor: to, focus: to }
  void grid.value?.reveal(to.r, to.c)
}

/** Store the draft and, optionally, step from its cell. False: the formula doesn't
 *  parse, and the draft stays open. */
function commitDraft(step?: [number, number]): boolean {
  const d = draft.value
  if (!d) return true
  const res = parseInput(d.text)
  if ('error' in res) {
    draftInvalid.value = true
    return false
  }
  draft.value = null
  draftInvalid.value = false
  if (d.text !== cellEditText(book.value?.cell(sheet.value, d.r, d.c))) {
    mutate((b) => b.setCells(sheet.value, [{ r: d.r, c: d.c, cell: res.cell }]))
  } else changed()
  if (step) goTo(d.r + step[0], d.c + step[1])
  grid.value?.focus()
  return true
}

function cancelDraft() {
  draft.value = null
  draftInvalid.value = false
  changed()
  grid.value?.focus()
}

const ARROWS: Record<string, [number, number] | undefined> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }

function onDraftKey(e: KeyboardEvent) {
  const d = draft.value
  if (!d || e.isComposing) return
  const step: [number, number] | undefined = e.key === 'Enter' ? [e.shiftKey ? -1 : 1, 0]
    : e.key === 'Tab' ? [0, e.shiftKey ? -1 : 1]
      : d.mode === 'enter' && d.origin === 'cell' ? ARROWS[e.key] : undefined
  if (step) {
    e.preventDefault()
    commitDraft(step)
  } else if (e.key === 'Escape') {
    // preventDefault also keeps a full-screen viewer open.
    e.preventDefault()
    e.stopPropagation()
    cancelDraft()
  }
}

function onGoto(text: string) {
  const g = parseRangeName(text)
  if (!g) return
  selection.value = { anchor: { r: g.r1, c: g.c1 }, focus: { r: g.r2, c: g.c2 } }
  void grid.value?.reveal(g.r1, g.c1)
  grid.value?.focus()
}

// ── Clipboard ────────────────────────────────────────────────────────────────────────

function selectionTsv(): string {
  return book.value ? toTsv(book.value.blockText(sheet.value, range.value)) : ''
}

function clearSelection() {
  mutate((b) => b.clearRange(sheet.value, range.value))
}

function pasteText(text: string) {
  const cells = parseTsv(text)
  if (!cells.length || !commitDraft()) return
  mutate((b) => {
    const out = b.pasteInto(sheet.value, range.value, cells)
    selection.value = { anchor: { r: out.r1, c: out.c1 }, focus: { r: out.r2, c: out.c2 } }
  })
}

/** Copy/cut/paste reach the document, not the grid: claim them while the grid has focus. */
function gridFocused(): boolean {
  const el = document.activeElement
  return !!el && !!root.value?.contains(el) && !(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)
}
function onCopy(e: ClipboardEvent) {
  if (!book.value || !e.clipboardData || !gridFocused()) return
  e.clipboardData.setData('text/plain', selectionTsv())
  e.preventDefault()
}
function onCut(e: ClipboardEvent) {
  onCopy(e)
  if (e.defaultPrevented && props.editing) clearSelection()
}
function onPaste(e: ClipboardEvent) {
  const text = e.clipboardData?.getData('text/plain')
  if (!props.editing || !text || !gridFocused()) return
  e.preventDefault()
  pasteText(text)
}
onMounted(() => {
  document.addEventListener('copy', onCopy)
  document.addEventListener('cut', onCut)
  document.addEventListener('paste', onPaste)
})
onBeforeUnmount(() => {
  document.removeEventListener('copy', onCopy)
  document.removeEventListener('cut', onCut)
  document.removeEventListener('paste', onPaste)
})

async function copyFromMenu(cut = false) {
  try {
    await navigator.clipboard.writeText(selectionTsv())
    if (cut) clearSelection()
  } catch {
    // Clipboard access denied (no user activation, or a sandboxed frame): nothing to do.
  }
}
async function pasteFromMenu() {
  try {
    pasteText(await navigator.clipboard.readText())
  } catch {
    notify({ level: 'warn', title: t('files.sheet.pasteBlocked') })
  }
}

// ── Rows, columns, sheets, history ───────────────────────────────────────────────────

const MAX_ROW_EDIT = 10_000
const MAX_COL_EDIT = 1_000

function restructure(kind: Restructure) {
  const g = range.value
  const byRow = kind === 'rowsAbove' || kind === 'rowsBelow' || kind === 'deleteRows'
  if ((byRow ? g.r2 - g.r1 >= MAX_ROW_EDIT : g.c2 - g.c1 >= MAX_COL_EDIT) || !commitDraft()) return
  mutate((b) => b.restructure(sheet.value, g, kind))
}

function step(dir: 'undo' | 'redo') {
  if (draft.value) cancelDraft()
  mutate((b) => (dir === 'undo' ? b.undo() : b.redo()))
}

const structureItems = computed<ContextMenuItem[][]>(() => {
  const g = range.value
  const rows = g.r2 - g.r1 + 1
  const cols = g.c2 - g.c1 + 1
  const item = (key: string, n: number, icon: string, kind: Restructure): ContextMenuItem =>
    ({ label: t(`files.sheet.${key}`, { count: n }, n), icon, onSelect: () => restructure(kind) })
  const out: ContextMenuItem[][] = []
  // Whole columns selected offer no row actions (and whole rows no column actions).
  if (rows <= MAX_ROW_EDIT) {
    out.push([
      item('insertRowsAbove', rows, 'i-lucide-between-horizontal-start', 'rowsAbove'),
      item('insertRowsBelow', rows, 'i-lucide-between-horizontal-end', 'rowsBelow'),
      item('deleteRows', rows, 'i-lucide-trash-2', 'deleteRows')
    ])
  }
  if (cols <= MAX_COL_EDIT) {
    out.push([
      item('insertColsLeft', cols, 'i-lucide-between-vertical-start', 'colsLeft'),
      item('insertColsRight', cols, 'i-lucide-between-vertical-end', 'colsRight'),
      item('deleteCols', cols, 'i-lucide-trash-2', 'deleteCols')
    ])
  }
  return out
})

const menuItems = computed<ContextMenuItem[][]>(() => {
  const copy = { label: t('files.sheet.copy'), icon: 'i-lucide-copy', kbds: ['meta', 'c'], onSelect: () => void copyFromMenu() }
  if (!props.editing) return [[copy]]
  return [
    [
      { label: t('files.sheet.cut'), icon: 'i-lucide-scissors', kbds: ['meta', 'x'], onSelect: () => void copyFromMenu(true) },
      copy,
      { label: t('files.sheet.paste'), icon: 'i-lucide-clipboard-paste', kbds: ['meta', 'v'], onSelect: () => void pasteFromMenu() },
      { label: t('files.sheet.clear'), icon: 'i-lucide-eraser', onSelect: clearSelection }
    ],
    ...structureItems.value
  ]
})

function selectSheet(index: number) {
  const b = book.value
  if (!b || index === sheet.value || !commitDraft()) return
  const from = b.sheets[sheet.value]
  if (from) remembered.set(from.id, selection.value)
  sheet.value = index
  selection.value = remembered.get(b.sheets[index]!.id) ?? A1()
}

function addSheet() {
  if (!commitDraft()) return
  mutate((b) => {
    sheet.value = b.addSheet(b.freeSheetName(t('files.sheet.newSheet')))
    selection.value = A1()
  })
}

function renameSheet(index: number, name: string) {
  const b = book.value
  if (!b) return
  const problem = sheetNameProblem(name, b.sheets.filter((_, i) => i !== index).map((s) => s.name))
  if (problem) {
    notify({ level: 'warn', title: t(`files.sheet.sheetName.${problem}`, { name }), force: true })
    return
  }
  mutate((bk) => bk.renameSheet(index, name))
}

// The sheet a delete waits on; the dialog at the bottom confirms it.
const pendingSheetRemove = ref<number | null>(null)
function removeSheet(index: number) {
  const b = book.value
  if (!b || b.sheets.length < 2) return
  pendingSheetRemove.value = index
}
function onSheetRemoveConfirmed() {
  const index = pendingSheetRemove.value
  pendingSheetRemove.value = null
  const b = book.value
  if (index === null || !b || b.sheets.length < 2 || !b.sheets[index]) return
  draft.value = null
  mutate((bk) => bk.deleteSheet(index))
  sheet.value = Math.min(index, b.sheets.length - 1)
  selection.value = A1()
}

// ── Save ─────────────────────────────────────────────────────────────────────────────

async function exportFile(): Promise<FileExport | null> {
  if (!commitDraft()) throw new Error(t('files.sheet.formulaError'))
  const b = book.value
  if (!b || !xlsx || !b.dirty) return null
  const fmt = saveFormat(props.pointer.ext)
  try {
    const wb = b.toWorkbook(xlsx.utils)
    // CSV goes out as a string so the Blob writes it as UTF-8.
    const data = fmt.bookType === 'csv'
      ? xlsx.write(wb, { type: 'string', bookType: 'csv' }) as string
      : xlsx.write(wb, { type: 'array', bookType: 'xlsx', compression: true }) as ArrayBuffer
    const blob = new Blob([data], { type: fmt.mime })
    return fmt.ext === props.pointer.ext ? { blob } : { blob, ext: fmt.ext }
  } catch (err) {
    console.error('[nexow] spreadsheet: could not write', err)
    throw new Error(t('files.sheet.saveError'))
  }
}

defineExpose({ exportFile })
</script>

<template>
  <div ref="root" class="flex h-full min-h-0 w-full flex-col bg-default">
    <div v-if="state === 'loading'" class="flex flex-1 items-center justify-center gap-2 text-xs text-muted">
      <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin" />
      {{ t('files.sheet.loading') }}
    </div>
    <div v-else-if="state === 'error' || !book" class="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-center">
      <UIcon name="i-lucide-sheet" class="size-6 text-muted" />
      <p class="text-xs text-muted">{{ t('files.sheet.openError') }}</p>
    </div>
    <template v-else>
      <SheetFormulaBar
        v-if="!compact || editing"
        :address="cellName(selection.anchor.r, selection.anchor.c)"
        :text="barText"
        :editing="editing"
        :stale="!!current?.stale"
        :invalid="draftInvalid"
        :can-undo="history.undo"
        :can-redo="history.redo"
        :actions="structureItems"
        @goto="onGoto"
        @focus="startDraft(null, 'bar')"
        @input="onDraftInput"
        @key="onDraftKey"
        @undo="step('undo')"
        @redo="step('redo')"
      />
      <p v-if="draftInvalid" class="shrink-0 border-b border-default bg-error/10 px-3 py-1 text-xs text-error">
        {{ t('files.sheet.formulaError') }}
      </p>
      <p v-else-if="csvWarning" class="shrink-0 border-b border-default bg-warning/10 px-3 py-1 text-xs text-warning">
        {{ t('files.sheet.csvOneSheet', { name: book.sheets[0]?.name ?? '' }) }}
      </p>
      <!-- Said up front, while editing, because it can't be undone after Save: the
           workbook writer keeps values, formulas, widths and number formats but not cell
           styling, charts or images. -->
      <p
        v-else-if="editing && pointer.ext !== 'csv'"
        class="shrink-0 truncate border-b border-default bg-warning/10 px-3 py-1 text-xs text-warning"
        :title="t('files.sheet.stylesNotKept')"
      >
        {{ t('files.sheet.stylesNotKeptShort') }}
      </p>
      <div class="relative min-h-0 flex-1">
        <SheetGrid
          ref="grid"
          v-model:selection="selection"
          :book="book"
          :version="version"
          :sheet="sheet"
          :editing="editing"
          :compact="compact"
          :draft="draft"
          :draft-invalid="draftInvalid"
          :menu-items="menuItems"
          :commit-draft="() => commitDraft()"
          @start-edit="startDraft($event, 'cell')"
          @draft-input="onDraftInput"
          @draft-key="onDraftKey"
          @clear="clearSelection"
          @undo="step('undo')"
          @redo="step('redo')"
          @resize="(c, px) => mutate((b) => b.setColWidth(sheet, c, px))"
        />
      </div>
      <SheetTabs
        v-if="editing || tabs.length > 1"
        :sheets="tabs"
        :active="sheet"
        :editing="editing"
        :can-delete="sheetCount > 1"
        @select="selectSheet"
        @add="addSheet"
        @rename="renameSheet"
        @remove="removeSheet"
      />
    </template>
    <UiConfirmModal
      :open="pendingSheetRemove !== null"
      :description="t('files.sheet.deleteSheetConfirm', { name: book?.sheets[pendingSheetRemove ?? -1]?.name ?? '' })"
      :confirm-label="t('files.sheet.deleteSheet')"
      :cancel-label="t('common.cancel')"
      @update:open="(v: boolean) => { if (!v) pendingSheetRemove = null }"
      @confirm="onSheetRemoveConfirmed"
    />
  </div>
</template>
