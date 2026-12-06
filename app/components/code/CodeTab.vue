<script setup lang="ts">
import type { WidgetVersion } from '~/widgets/db'
import { ENTRY_PATH, versionFiles } from '~/widgets/files'
import { WIDGET_STARTER_TEMPLATE } from '~/codegen/widgetPrompt'
import { languageForPath } from '~/components/code/codeLang'
import { notify } from '~/utils/notify'
import { UPLOAD_EXTENSIONS, type UploadedFile } from '~/widgets/upload'
import { useWidgetDownload } from '~/composables/widgets/useWidgetDownload'
import { zipSlug } from '~/widgets/zip'
import {
  assetDisplayPath,
  assetExtensions,
  assetKindOf,
  assetPathFor,
  findAsset,
  isAssetPointerPath,
  type AssetChange,
  type AssetPointer
} from '~/widgets/assets'
import { putAsset } from '~/widgets/assetStore'
import { assetErrorMessage } from '~/files/fileWidgetTree'
import { ownsAsset } from '~/files/ownership'
import { README_PATH } from '~/widgets/docs'
import type { FileOpsChange } from '~/widgets/fileOps'

// Code tab body: file explorer, native editor and save actions. The editor is always shown
// (no separate read-only view) so scroll, selection, and editing stay predictable.
// `modelValue` is the live editor draft (two-way bound back to the host); the
// host still owns the draft + the version actions and just wires `save`/
// `updateCurrent` to its composable.
//
// The explorer is shown for EVERY widget, single-file ones included — a widget is a repo,
// and hiding the pane until a second file appeared would make that a mode nobody finds.
// For the legacy widgets that are still the norm it lists one row, `index.js`, and editing
// behaves exactly as it did before the pane existed.
const props = withDefaults(
  defineProps<{
    modelValue: string
    activeVersion: WidgetVersion | null
    isModified: boolean
    /** True while codegen is streaming — show a live preview instead of the editor. */
    generating?: boolean
    /** Incremental module source as write_widget streams in. */
    streamedCode?: string
    /**
     * This copy came from a version published COMPILED, so it may be read and run but
     * not changed (see ~/widgets/compiled).
     *
     * The save actions are hidden rather than shown-and-disabled, and a line says why:
     * the store refuses these writes anyway, so leaving the buttons up would offer an
     * action that silently does nothing — the worst of the three options.
     */
    readOnly?: boolean
    /** Names the downloaded archive and the folder inside it. */
    widgetTitle?: string
    /** True while an upload is being committed — the button waits rather than letting a
     *  second pick race the first one's version write. */
    uploading?: boolean
    /** Commit a change to the widget's uploaded FILES (images, video, PDF, Word, Excel —
     *  see ~/widgets/assets) on the version shown. Resolves null or a user-facing error.
     *  Absent: those files are view-only here. */
    commitAssets?: (change: AssetChange) => Promise<string | null>
    /** Create / rename / delete a text file: ONE commit that also carries `edits`.
     *  Resolves `error` or the paths the files landed at. Absent: no file actions. */
    editFiles?: (change: FileOpsChange) => Promise<{ error?: string; landed?: Record<string, string> }>
  }>(),
  { generating: false, streamedCode: '', readOnly: false, widgetTitle: '', uploading: false, commitAssets: undefined, editFiles: undefined }
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
  /** `edits` = unsaved changes to files OTHER than the entry (path → full text). */
  save: [edits: Record<string, string>]
  updateCurrent: [edits: Record<string, string>]
  /** Discard unsaved edits and restore the active version's code. */
  cancel: []
  /** Files the user picked off disk, already read as text. The host merges them into the
   *  tree and commits a version — this component never writes. */
  upload: [files: UploadedFile[]]
  /** True while a non-entry file has unsaved edits (the host's version-switch guard). */
  dirty: [value: boolean]
}>()

const { t } = useI18n({ useScope: 'global' })

// The tree the explorer lists. `versionFiles` is total: a pre-repo version reads as exactly
// one `index.js`, so this never has to branch on which shape the version was stored in.
//
// The ENTRY's source comes from `modelValue` rather than the stored version, so the row the
// reader is editing reflects their unsaved draft (its size, and the dirty dot).
const storedFiles = computed(() => versionFiles(props.activeVersion))

// Unsaved edits to every file that is NOT the entry (README, docs, JSON, CSS, helper
// modules…). The entry's draft lives in the host (`modelValue`); these live here and travel
// up with the save, so the host's commit carries one tree. An edit that returns to the
// stored text is dropped, so "modified" means actually different.
const edits = ref<Record<string, string>>({})
watch(() => props.activeVersion?.id, () => { edits.value = {} })

const files = computed(() =>
  storedFiles.value.map((f) => {
    if (f.path === ENTRY_PATH) return { ...f, code: props.modelValue }
    const draft = edits.value[f.path]
    return draft === undefined ? f : { ...f, code: draft }
  })
)

const wrapReadOnly = ref(true)
const activePath = ref(ENTRY_PATH)
// A file can vanish under the selection when the active version changes (restore, or an
// agent deleting one). Fall back to the entry rather than leaving the editor on a path
// that no longer exists.
watch(files, (next) => {
  if (!next.some((f) => f.path === activePath.value)) activePath.value = ENTRY_PATH
})

const isEntryActive = computed(() => activePath.value === ENTRY_PATH)
// An uploaded file's pointer opens in the file viewer (its owner can edit it there), never
// as the JSON it is stored as.
const activeAsset = computed(() => (isAssetPointerPath(activePath.value) ? findAsset(files.value, activePath.value) : null))
const assetEditable = computed(() => !props.readOnly && !!props.commitAssets && !!activeAsset.value && ownsAsset(activeAsset.value.pointer))
async function commitActiveAsset(next: AssetPointer): Promise<string | null> {
  const a = activeAsset.value
  if (!a || !props.commitAssets) return t('files.state.missing')
  return props.commitAssets({ put: [{ path: a.path, pointer: next }] })
}
// The uploaded file a remove waits on; the dialog at the bottom confirms it.
const pendingAssetRemove = ref<{ path: string, name: string } | null>(null)
function removeActiveAsset() {
  const a = activeAsset.value
  if (!a || !props.commitAssets) return
  pendingAssetRemove.value = { path: a.path, name: a.pointer.name }
}
async function onAssetRemoveConfirmed() {
  const target = pendingAssetRemove.value
  pendingAssetRemove.value = null
  if (!target || !props.commitAssets) return
  const error = await props.commitAssets({ remove: [target.path] })
  if (error) notify({ level: 'error', title: error, force: true })
}
const activeFileCode = computed(
  () => files.value.find((f) => f.path === activePath.value)?.code ?? ''
)

// Every text file is editable. A compiled copy (`readOnly`) shows non-entry files as
// plain highlighted code, since the store refuses those writes anyway.
const editorReadOnly = computed(() => props.readOnly && !isEntryActive.value)

function onFileInput(value: string) {
  const path = activePath.value
  const stored = storedFiles.value.find((f) => f.path === path)?.code ?? ''
  const next = { ...edits.value }
  if (value === stored) delete next[path]
  else next[path] = value
  edits.value = next
}

const editedPaths = computed(() => Object.keys(edits.value))
const hasChanges = computed(() => props.isModified || editedPaths.value.length > 0)
const dirtyPaths = computed(() => (props.isModified ? [ENTRY_PATH, ...editedPaths.value] : editedPaths.value))

watch(editedPaths, (paths) => emit('dirty', paths.length > 0))
onBeforeUnmount(() => emit('dirty', false))

// --- File actions: new / rename / delete a text file ------------------------------------
// Each is ONE commit (the pending edits ride along), so none of them can lose what is on
// screen. The in-app prompt/confirm dialogs keep the surface small; the plan refuses anything unsafe.
const renamable = computed(() =>
  !props.readOnly && !!props.editFiles && !isEntryActive.value && !activeAsset.value
  && activePath.value !== README_PATH
)
const fileBusy = ref(false)

async function runFileOp(change: FileOpsChange, pick?: string) {
  if (!props.editFiles || fileBusy.value) return
  fileBusy.value = true
  try {
    const res = await props.editFiles({ ...change, edits: { ...edits.value } })
    if (res.error) {
      notify({ level: 'error', title: t('widget.code.fileOpFailed'), description: res.error, force: true })
      return
    }
    edits.value = {}
    if (pick) activePath.value = res.landed?.[pick] ?? pick
  } finally {
    fileBusy.value = false
  }
}
// The file dialogs: which one is open, with the path it started from.
const fileDialog = ref<{ kind: 'new' | 'rename'; from: string } | null>(null)
const pendingDelete = ref<string | null>(null)

function onNewFile() {
  fileDialog.value = { kind: 'new', from: 'docs/notes.md' }
}
function onRenameFile() {
  fileDialog.value = { kind: 'rename', from: activePath.value }
}
function onFileDialogSubmit(path: string) {
  const dialog = fileDialog.value
  fileDialog.value = null
  if (dialog?.kind === 'new') runFileOp({ create: [path] }, path)
  else if (dialog && path !== dialog.from) runFileOp({ rename: [{ from: dialog.from, to: path }] }, path)
}
function onDeleteFile() {
  pendingDelete.value = activePath.value
}
function onDeleteConfirmed() {
  const path = pendingDelete.value
  pendingDelete.value = null
  if (!path) return
  activePath.value = ENTRY_PATH
  runFileOp({ remove: [path] })
}

function onSave() { emit('save', { ...edits.value }) }
function onUpdateCurrent() { emit('updateCurrent', { ...edits.value }) }
function onCancel() {
  edits.value = {}
  emit('cancel')
}

// Brand-new widget: show the starter skeleton in the editor without pushing it into
// the parent draft until the user actually edits (keeps isModified false).
const starterDoc = computed(() =>
  !props.activeVersion && !props.modelValue.trim() ? WIDGET_STARTER_TEMPLATE : undefined
)

// While a rebuild is in flight the stream buffer is cleared first — keep the current
// version on screen until the first new line lands, instead of flashing "// Generating…".
const currentCode = computed(
  () => props.modelValue || props.activeVersion?.code || ''
)
const previewCode = computed(() => props.streamedCode || currentCode.value)
const waitingForFirstCode = computed(
  () => props.generating && !props.streamedCode.trim() && !currentCode.value.trim()
)

// --- Explorer width ---------------------------------------------------------
// Deliberately NOT PanelResizeHandle: that one is bound to usePanelBehavior's global
// right-edge panel widths (sessionStorage `nexow-panels-width`) — wrong axis, wrong scope.
// This mirrors PromptChat's local pointer-drag handle instead.
const EXPLORER_MIN = 120
const EXPLORER_MAX = 320
const explorerWidth = useState('nexow-code-explorer-w', () => 176)
const resizing = ref(false)
let startX = 0
let startW = 0
let frame = 0

function onHandleDown(e: PointerEvent) {
  resizing.value = true
  startX = e.clientX
  startW = explorerWidth.value
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
}
function onHandleMove(e: PointerEvent) {
  if (!resizing.value) return
  const x = e.clientX
  // rAF-coalesced: a pointermove per frame is plenty and the grid reflow is not free.
  if (frame) return
  frame = requestAnimationFrame(() => {
    frame = 0
    explorerWidth.value = Math.min(EXPLORER_MAX, Math.max(EXPLORER_MIN, startW + (x - startX)))
  })
}
function onHandleUp(e: PointerEvent) {
  resizing.value = false
  ;(e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId)
}
function onHandleKey(e: KeyboardEvent) {
  const step = e.shiftKey ? 48 : 16
  if (e.key === 'ArrowLeft') explorerWidth.value = Math.max(EXPLORER_MIN, explorerWidth.value - step)
  else if (e.key === 'ArrowRight') explorerWidth.value = Math.min(EXPLORER_MAX, explorerWidth.value + step)
  else return
  e.preventDefault()
}

onBeforeUnmount(() => {
  if (frame) cancelAnimationFrame(frame)
})

// --- Upload / download -------------------------------------------------------
// A widget is a repo, and a repo you can only edit one file at a time through a browser
// textarea is a repo you cannot actually work with. These two buttons are the doors:
// text files in, the whole tree out.
const { openFiles } = useFilePicker()
const downloading = ref(false)
// The parent's `uploading` only goes true once the emit lands, so it cannot cover the
// picker-open window. This does.
const picking = ref(false)

const { download } = useWidgetDownload()
/** The archive's name, shown in the button's tooltip — the same slug the download uses. */
const archiveName = computed(() => zipSlug(props.widgetTitle))

/**
 * Download the tree as it is ON SCREEN — `files` already carries the unsaved editor draft
 * as the entry's contents. Downloading the stored version instead would hand the user a
 * different program from the one they are looking at, with nothing saying so.
 */
async function onDownload() {
  if (downloading.value) return
  downloading.value = true
  try {
    await download(files.value, props.widgetTitle)
  } finally {
    downloading.value = false
  }
}

/**
 * Pick files and hand their TEXT up.
 *
 * Read here rather than in the host because only this component has the user gesture the
 * picker needs; everything after that (what the paths become, what the merge refuses, what
 * gets committed) is the host's, through ~/widgets/upload.
 *
 * A file that cannot be decoded as text is skipped rather than committed as mojibake — the
 * extension filter already keeps binaries out of the dialog, but a user can always type a
 * name into it.
 */
async function onUpload() {
  if (props.uploading || picking.value) return
  picking.value = true
  try {
    const picked = await openFiles({
      // One filter for both halves of a widget: its code, and the files it shows.
      mimeType: props.commitAssets ? 'application/octet-stream' : 'text/plain',
      extensions: [...UPLOAD_EXTENSIONS, ...(props.commitAssets ? assetExtensions().map((e) => `.${e}`) : [])],
      multiple: true,
      pickerId: 'widget-source'
    })
    if (!picked.length) return
    // Images, video, PDF, Word, Excel: stored as bytes, committed as pointers.
    const binaries = props.commitAssets ? picked.filter((f) => !!assetKindOf(f)) : []
    if (binaries.length) await uploadAssets(binaries)
    const textFiles = picked.filter((f) => !binaries.includes(f))
    if (!textFiles.length) return
    const read = await Promise.all(
      textFiles.map(async (file): Promise<UploadedFile | null> => {
        try {
          return { name: file.name, text: await file.text() }
        } catch {
          return null
        }
      })
    )
    const uploads = read.filter((f): f is UploadedFile => !!f)
    if (!uploads.length) {
      notify({ level: 'error', title: t('widget.code.uploadUnreadable'), force: true })
      return
    }
    emit('upload', uploads)
  } finally {
    picking.value = false
  }
}

async function uploadAssets(list: File[]) {
  if (!props.commitAssets) return
  const put: { path: string; pointer: AssetPointer }[] = []
  for (const file of list) {
    try {
      const pointer = await putAsset(file, { name: file.name })
      // Re-uploading a file with the same name REPLACES it (the same rule as code uploads).
      const existing = files.value.find((f) => isAssetPointerPath(f.path) && findAsset([f], f.path)?.pointer.name === file.name)
      put.push({ path: existing?.path ?? assetPathFor(pointer.name, pointer.ext, pointer.sha256), pointer })
    } catch (err) {
      notify({ level: 'error', title: assetErrorMessage(err, t, file.name), force: true })
    }
  }
  if (!put.length) return
  const error = await props.commitAssets({ put })
  if (error) {
    notify({ level: 'error', title: t('widget.code.uploadFailed'), description: error, force: true })
    return
  }
  activePath.value = put[0]!.path
  notify({ level: 'success', title: t('widget.code.uploadDone'), description: put.map((p) => p.pointer.name).join(', '), record: false, force: true })
}

// Collapsing is a CHOICE, never a width rule.
//
// This started as a container query that hid the pane below 30rem, which was wrong twice:
// an ordinary dashboard tile makes this panel ~425px, so the sidebar was invisible in the
// common case — the exact opposite of "show it for every widget" — and a pane that vanishes
// on its own gives the reader no way to bring it back. Now it is shown at every width and
// the reader collapses it when they want the room, which is also what makes it safe to keep
// on a small tile.
const explorerCollapsed = useState('nexow-code-explorer-collapsed', () => false)
</script>

<template>
  <div :class="{ 'code-tab--wrap': wrapReadOnly }" class="code-tab flex h-full min-h-0 flex-1 flex-col gap-2 overflow-hidden">
    <!-- One thin row that earns its height twice: it names the file being edited (the
         explorer can be collapsed, and then nothing else did) and it holds the two doors
         in and out of the repo. -->
    <button v-if="generating || editorReadOnly" type="button" class="self-end rounded px-2 py-1 text-xs text-muted hover:bg-elevated" :aria-pressed="wrapReadOnly" @click="wrapReadOnly = !wrapReadOnly">{{ t('widget.code.wrapLines') }}</button>
    <div class="code-tab-toolbar flex min-w-0 shrink-0 flex-wrap items-center gap-1">
      <UIcon name="i-lucide-file-code-2" class="size-3 shrink-0 text-dimmed" />
      <span class="min-w-0 flex-1 truncate font-mono text-[10px] text-dimmed">{{ assetDisplayPath(activePath) }}</span>
      <UTooltip
        v-if="!readOnly"
        :text="t('widget.code.uploadFiles', { exts: UPLOAD_EXTENSIONS.join(' ') })"
      >
        <UButton
          size="3xs"
          color="neutral"
          variant="ghost"
          icon="i-lucide-upload"
          :loading="uploading || picking"
          :disabled="generating"
          :aria-label="t('widget.code.uploadFiles', { exts: UPLOAD_EXTENSIONS.join(' ') })"
          @click="onUpload"
        />
      </UTooltip>
      <UTooltip v-if="!readOnly && editFiles" :text="t('widget.code.newFile')">
        <UButton
          size="3xs" color="neutral" variant="ghost" icon="i-lucide-file-plus"
          :loading="fileBusy" :disabled="generating"
          :aria-label="t('widget.code.newFile')"
          @click="onNewFile"
        />
      </UTooltip>
      <template v-if="renamable">
        <UTooltip :text="t('widget.code.renameFile')">
          <UButton
            size="3xs" color="neutral" variant="ghost" icon="i-lucide-pencil"
            :disabled="generating || fileBusy"
            :aria-label="t('widget.code.renameFile')"
            @click="onRenameFile"
          />
        </UTooltip>
        <UTooltip :text="t('widget.code.deleteFile')">
          <UButton
            size="3xs" color="neutral" variant="ghost" icon="i-lucide-trash-2"
            :disabled="generating || fileBusy"
            :aria-label="t('widget.code.deleteFile')"
            @click="onDeleteFile"
          />
        </UTooltip>
      </template>
      <UTooltip v-if="assetEditable" :text="t('widget.code.removeFile')">
        <UButton
          size="3xs"
          color="neutral"
          variant="ghost"
          icon="i-lucide-trash-2"
          :disabled="generating"
          :aria-label="t('widget.code.removeFile')"
          @click="removeActiveAsset"
        />
      </UTooltip>
      <UTooltip :text="t('widget.code.downloadZip', { name: archiveName })">
        <UButton
          size="3xs"
          color="neutral"
          variant="ghost"
          icon="i-lucide-download"
          :loading="downloading"
          :aria-label="t('widget.code.downloadZip', { name: archiveName })"
          @click="onDownload"
        />
      </UTooltip>
    </div>

    <div class="code-tab-body flex min-h-0 flex-1 gap-0 overflow-hidden">
      <!-- One element owns the width so collapse/expand is a single transition rather
           than a swap between two boxes (which reads as a jump, not a slide). -->
      <div
        class="code-tab-explorer shrink-0 overflow-hidden"
        :class="resizing ? '' : 'code-tab-explorer-animated'"
        :style="{ width: explorerCollapsed ? '1.75rem' : `${explorerWidth}px` }"
      >
        <button
          v-if="explorerCollapsed"
          type="button"
          class="flex size-7 items-center justify-center rounded text-dimmed transition-colors hover:bg-elevated hover:text-muted"
          :title="t('widget.code.showFiles')"
          :aria-label="t('widget.code.showFiles')"
          @click="explorerCollapsed = false"
        >
          <UIcon name="i-lucide-folder-tree" class="size-3.5" />
        </button>
        <CodeFileTree
          v-else
          v-model="activePath"
          :files="files"
          :dirty-paths="dirtyPaths"
          :streaming-path="generating ? ENTRY_PATH : null"
          @collapse="explorerCollapsed = true"
        />
      </div>
      <div
        v-if="!explorerCollapsed"
        class="code-tab-handle group relative w-1.5 shrink-0 cursor-col-resize"
        role="separator"
        aria-orientation="vertical"
        tabindex="0"
        :aria-label="t('widget.code.resizeExplorer')"
        @pointerdown="onHandleDown"
        @pointermove="onHandleMove"
        @pointerup="onHandleUp"
        @pointercancel="onHandleUp"
        @keydown="onHandleKey"
      >
        <span
          class="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-default/60 transition-colors group-hover:bg-primary/60"
          :class="resizing ? 'bg-primary/60' : ''"
        />
      </div>

      <div class="flex min-w-0 min-h-0 flex-1 flex-col gap-2 overflow-hidden">
        <!-- Live stream while codegen is in flight (write_widget tool input). -->
        <div v-if="generating" class="min-h-0 flex-1 overflow-auto">
          <CodeStreamWaitingAscii v-if="waitingForFirstCode" />
          <CodeBlock v-else :code="previewCode" />
        </div>
        <div v-else-if="activeAsset" class="relative min-h-0 flex-1 overflow-hidden rounded-lg border border-default">
          <FilesFileViewer
            :key="activeAsset.path"
            :pointer="activeAsset.pointer"
            :path="activeAsset.displayPath"
            :can-edit="assetEditable"
            :commit="commitActiveAsset"
          />
        </div>
        <div v-else-if="editorReadOnly" class="min-h-0 flex-1 overflow-auto">
          <CodeBlock :code="activeFileCode" :language="languageForPath(activePath)" />
        </div>
        <LazyCodeEditor
          v-else-if="!isEntryActive"
          :key="activePath"
          :model-value="activeFileCode"
          :language="languageForPath(activePath)"
          @update:model-value="onFileInput"
        />
        <LazyCodeEditor
          v-else
          key="entry"
          :model-value="modelValue"
          :initial-doc="starterDoc"
          @update:model-value="emit('update:modelValue', $event)"
        />

        <p
          v-if="readOnly"
          class="flex shrink-0 items-start gap-1.5 rounded-lg border border-default p-2 text-[11px] leading-4 text-muted"
        >
          <UIcon name="i-lucide-package" class="mt-px size-3.5 shrink-0" />
          {{ t('widget.code.compiledReadOnly') }}
        </p>
        <div v-else-if="!generating && hasChanges" class="flex shrink-0 items-center gap-2">
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            icon="i-lucide-x"
            :label="t('widget.code.cancel')"
            @click="onCancel"
          />
          <UButton
            size="xs"
            color="neutral"
            variant="outline"
            icon="i-lucide-pencil-line"
            :label="t('widget.code.updateCurrentVersion')"
            :disabled="!activeVersion || !modelValue.trim()"
            @click="onUpdateCurrent"
          />
          <UButton
            size="xs"
            color="primary"
            icon="i-lucide-save"
            :label="t('widget.code.saveAsNewVersion')"
            :disabled="!modelValue.trim()"
            @click="onSave"
          />
        </div>
      </div>
    </div>
    <UiPromptModal
      :open="!!fileDialog"
      :title="t(fileDialog?.kind === 'rename' ? 'widget.code.renameFile' : 'widget.code.newFile')"
      :description="t(fileDialog?.kind === 'rename' ? 'widget.code.renameFilePrompt' : 'widget.code.newFilePrompt')"
      :initial-value="fileDialog?.from ?? ''"
      :submit-label="t('common.save')"
      :cancel-label="t('common.cancel')"
      @update:open="(v: boolean) => { if (!v) fileDialog = null }"
      @submit="onFileDialogSubmit"
    />
    <UiConfirmModal
      :open="!!pendingDelete"
      :title="t('widget.code.deleteFile')"
      :description="t('widget.code.deleteFileConfirm', { name: pendingDelete ?? '' })"
      :confirm-label="t('widget.code.deleteFile')"
      :cancel-label="t('common.cancel')"
      @update:open="(v: boolean) => { if (!v) pendingDelete = null }"
      @confirm="onDeleteConfirmed"
    />
    <UiConfirmModal
      :open="!!pendingAssetRemove"
      :title="t('widget.code.removeFile')"
      :description="t('widget.code.removeFileConfirm', { name: pendingAssetRemove?.name ?? '' })"
      :confirm-label="t('widget.code.removeFile')"
      :cancel-label="t('common.cancel')"
      @update:open="(v: boolean) => { if (!v) pendingAssetRemove = null }"
      @confirm="onAssetRemoveConfirmed"
    />
  </div>
</template>

<style scoped>
/* Never wider than half the panel: on a small tile a fixed 176px pane would leave the
   editor a sliver, and the reader would have to drag the handle before they could read
   their own code. */
.code-tab-explorer {
  max-width: 50%;
}
/* Animated only when NOT dragging: transitioning width during a pointer-driven resize
   makes the handle lag the cursor. */
.code-tab-explorer-animated {
  transition: width 180ms cubic-bezier(0.4, 0, 0.2, 1);
}
@media (prefers-reduced-motion: reduce) {
  .code-tab-explorer-animated {
    transition: none;
  }
}
</style>

<style scoped>
.code-tab--wrap :deep(pre) { white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
