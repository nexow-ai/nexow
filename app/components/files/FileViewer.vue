<script setup lang="ts">
// One widget file — an image, video, MP3, PDF, Word or Excel document — shown, and for its
// owner edited, in the host page.
//
// The host draws this (never the sandbox): a sandbox frame has no frame-src, no Office
// player and an opaque origin that can't load a blob: URL, so a widget asks for it with
// ctx.embed.file / ctx.files.open and the host does the rest. Everything the formats share
// lives here — loading, the toolbar, Save (store the bytes, then commit a version through
// the host's `commit`). Each format is its own lazily-loaded component (see
// ~/files/editor for the contract), so a PDF's pdf.js never loads for a spreadsheet.
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import type { AssetPointer } from '~/widgets/assets'
import { formatAssetSize } from '~/widgets/assets'
import { AssetStoreError, assetBlob, assetBytes, assetUrl, putAsset, putPoster } from '~/widgets/assetStore'
import { canEditFormat, renameExt, type FileFormatExpose } from '~/files/editor'
import { notify } from '~/utils/notify'
import { assetErrorMessage } from '~/files/fileWidgetTree'

const props = withDefaults(defineProps<{
  pointer: AssetPointer
  /** The file's display path in its widget (`assets/report.pdf`). */
  path: string
  /** May this viewer edit it? (The owner, on their own dashboard.) */
  canEdit?: boolean
  /** Inside a widget box: a slimmer toolbar that floats over the file. */
  compact?: boolean
  /** Open straight into edit mode ("Edit widget" on a File widget). */
  startEditing?: boolean
  /** Commit an edited file as a new version. Resolves null on success, or a user-facing
   *  error. Absent: the viewer is read-only. */
  commit?: (next: AssetPointer) => Promise<string | null>
  /** Show a close button (the modal). */
  closable?: boolean
}>(), {
  canEdit: false,
  compact: false,
  startEditing: false,
  commit: undefined,
  closable: false
})

const emit = defineEmits<{
  close: []
  /** Ask the host for the full-screen viewer. */
  expand: []
  /** A save landed; the host's tree now holds `pointer`. */
  saved: [pointer: AssetPointer]
  /** Edit mode toggled (the File widget hides its chrome while editing). */
  'update:editing': [editing: boolean]
}>()

const { t } = useI18n({ useScope: 'global' })

const url = ref<string | null>(null)
const loadState = ref<'loading' | 'ready' | 'private' | 'missing' | 'error'>('loading')
const editing = ref(false)
const dirty = ref(false)
const saving = ref(false)
const formatError = ref('')
const format = shallowRef<FileFormatExpose | null>(null)

const editable = computed(() => props.canEdit && !!props.commit && canEditFormat(props.pointer))
const kindLabel = computed(() => t(`files.kind.${props.pointer.kind}`))
const kindIcon = computed(() => ({
  image: 'i-lucide-image',
  video: 'i-lucide-film',
  audio: 'i-lucide-music',
  pdf: 'i-lucide-file-text',
  word: 'i-lucide-file-type',
  excel: 'i-lucide-sheet',
  text: 'i-lucide-notepad-text',
  slides: 'i-lucide-presentation'
}[props.pointer.kind]))

// The bytes a format asks for, fetched once per pointer.
let bytesPromise: Promise<ArrayBuffer> | null = null
function loadBytes(): Promise<ArrayBuffer> {
  if (!bytesPromise) {
    const p = assetBytes(props.pointer)
    bytesPromise = p
    p.catch((err) => {
      if (bytesPromise === p) bytesPromise = null
      if (err instanceof AssetStoreError && err.code === 'private') loadState.value = 'private'
      else if (err instanceof AssetStoreError && err.code === 'not-found') loadState.value = 'missing'
    })
  }
  return bytesPromise.then((b) => b.slice(0))
}

let generation = 0
async function resolve() {
  const mine = ++generation
  bytesPromise = null
  formatError.value = ''
  loadState.value = 'loading'
  try {
    const next = await assetUrl(props.pointer)
    if (mine !== generation) return
    url.value = next
    // No URL at all means this viewer may not read the file (someone else's private file).
    loadState.value = next ? 'ready' : 'private'
  } catch {
    if (mine === generation) loadState.value = 'error'
  }
}

// A new pointer (a save landed, or another version was picked) is a new file.
watch(() => `${props.pointer.sha256}:${props.pointer.owner}`, () => {
  dirty.value = false
  void resolve()
}, { immediate: true })

watch(() => props.startEditing, (v) => {
  if (v && editable.value) setEditing(true)
}, { immediate: true })

function setEditing(v: boolean) {
  editing.value = v
  if (!v) dirty.value = false
  emit('update:editing', v)
}

// Unsaved edits are only dropped after the dialog at the bottom confirms it.
const discardOpen = ref(false)
function discard() {
  if (dirty.value) discardOpen.value = true
  else discardEdits()
}
function discardEdits() {
  formatError.value = ''
  setEditing(false)
}

function storeErrorMessage(err: unknown): string {
  if (err instanceof AssetStoreError) return assetErrorMessage(err, t, props.pointer.name)
  return err instanceof Error && err.message ? err.message : t('files.saveError', { name: props.pointer.name })
}

async function save() {
  if (!format.value || !props.commit || saving.value) return
  saving.value = true
  formatError.value = ''
  try {
    const out = await format.value.exportFile()
    if (!out) {
      setEditing(false)
      return
    }
    const ext = out.ext ?? props.pointer.ext
    let poster = props.pointer.poster
    if (out.poster === null) poster = undefined
    else if (out.poster) poster = await putPoster(out.poster)
    const next = await putAsset(out.blob, {
      name: ext === props.pointer.ext ? props.pointer.name : renameExt(props.pointer.name, ext),
      ext,
      poster,
      meta: props.pointer.meta
    })
    const error = await props.commit(next)
    if (error) {
      formatError.value = error
      return
    }
    notify({ level: 'success', title: t('files.saved', { name: next.name }) })
    setEditing(false)
    emit('saved', next)
  } catch (err) {
    formatError.value = storeErrorMessage(err)
  } finally {
    saving.value = false
  }
}

async function download() {
  try {
    const blob = await assetBlob(props.pointer)
    const href = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = href
    a.download = props.pointer.name
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(href), 10_000)
  } catch (err) {
    notify({ level: 'error', title: storeErrorMessage(err), force: true })
  }
}

// Leaving with unsaved edits is the one irreversible thing here; ask first.
function onBeforeUnload(e: BeforeUnloadEvent) {
  if (editing.value && dirty.value) e.preventDefault()
}
if (import.meta.client) window.addEventListener('beforeunload', onBeforeUnload)
onBeforeUnmount(() => {
  if (import.meta.client) window.removeEventListener('beforeunload', onBeforeUnload)
})

defineExpose({ save, discard, editing })
</script>

<template>
  <div
    class="files-viewer relative flex h-full w-full min-h-0 flex-col overflow-hidden bg-default text-default"
    :class="compact ? 'group/fileviewer' : ''"
  >
    <!-- Toolbar. In a widget box it floats over the file and shows on hover (the file IS
         the widget); full screen, and while editing, it is a fixed row. -->
    <div
      class="z-10 flex h-9 shrink-0 items-center gap-1 border-b border-default bg-default/95 px-2 backdrop-blur"
      :class="compact && !editing
        ? 'absolute inset-x-0 top-0 opacity-0 transition-opacity group-hover/fileviewer:opacity-100 focus-within:opacity-100'
        : ''"
    >
      <UIcon :name="kindIcon" class="size-4 shrink-0 text-muted" />
      <span class="min-w-0 truncate text-xs font-medium" :title="path">{{ pointer.name }}</span>
      <span class="hidden shrink-0 text-[11px] text-dimmed sm:inline">{{ kindLabel }} · {{ formatAssetSize(pointer.size) }}</span>
      <div class="ms-auto flex shrink-0 items-center gap-1">
        <template v-if="editing">
          <UButton size="xs" color="neutral" variant="ghost" :disabled="saving" :label="t('files.toolbar.discard')" @click="discard" />
          <UButton
            size="xs"
            color="primary"
            icon="i-lucide-check"
            :loading="saving"
            :disabled="!dirty"
            :label="saving ? t('files.toolbar.saving') : t('files.toolbar.save')"
            @click="save"
          />
        </template>
        <template v-else>
          <UTooltip v-if="editable && loadState === 'ready'" :text="t('files.toolbar.editTitle')">
            <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-pencil" :label="compact ? undefined : t('files.toolbar.edit')" :aria-label="t('files.toolbar.edit')" @click="setEditing(true)" />
          </UTooltip>
          <UTooltip :text="t('files.toolbar.download')">
            <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-download" :aria-label="t('files.toolbar.download')" :disabled="loadState !== 'ready'" @click="download" />
          </UTooltip>
          <UTooltip v-if="compact" :text="t('files.toolbar.fullscreen')">
            <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-maximize-2" :aria-label="t('files.toolbar.fullscreen')" @click="emit('expand')" />
          </UTooltip>
        </template>
        <UButton v-if="closable" size="xs" color="neutral" variant="ghost" icon="i-lucide-x" :aria-label="t('files.toolbar.close')" @click="emit('close')" />
      </div>
    </div>

    <p v-if="formatError" class="shrink-0 border-b border-default bg-error/10 px-3 py-1.5 text-xs text-error">{{ formatError }}</p>

    <div class="relative min-h-0 flex-1">
      <USkeleton v-if="loadState === 'loading'" class="absolute inset-0 rounded-none" />
      <div
        v-else-if="loadState !== 'ready'"
        class="absolute inset-0 flex flex-col items-center justify-center gap-2 px-4 text-center"
      >
        <UIcon :name="loadState === 'private' ? 'i-lucide-lock' : 'i-lucide-file-x'" class="size-6 text-muted" />
        <p class="text-sm font-medium">{{ pointer.name }}</p>
        <p class="text-xs text-muted">
          {{ loadState === 'private' ? t('files.state.private') : loadState === 'missing' ? t('files.state.missing') : t('files.state.error') }}
        </p>
      </div>
      <template v-else>
        <LazyFilesImageFile
          v-if="pointer.kind === 'image'"
          :ref="(el: unknown) => (format = el as FileFormatExpose | null)"
          :key="pointer.sha256"
          :pointer="pointer" :url="url" :load-bytes="loadBytes" :editing="editing" :compact="compact"
          @dirty="dirty = $event" @error="formatError = $event"
        />
        <LazyFilesVideoFile
          v-else-if="pointer.kind === 'video'"
          :ref="(el: unknown) => (format = el as FileFormatExpose | null)"
          :key="pointer.sha256"
          :pointer="pointer" :url="url" :load-bytes="loadBytes" :editing="editing" :compact="compact"
          @dirty="dirty = $event" @error="formatError = $event"
        />
        <LazyFilesAudioFile
          v-else-if="pointer.kind === 'audio'"
          :ref="(el: unknown) => (format = el as FileFormatExpose | null)"
          :key="pointer.sha256"
          :pointer="pointer" :url="url" :load-bytes="loadBytes" :editing="editing" :compact="compact"
          @dirty="dirty = $event" @error="formatError = $event"
        />
        <LazyFilesPdfFile
          v-else-if="pointer.kind === 'pdf'"
          :ref="(el: unknown) => (format = el as FileFormatExpose | null)"
          :key="pointer.sha256"
          :pointer="pointer" :url="url" :load-bytes="loadBytes" :editing="editing" :compact="compact"
          @dirty="dirty = $event" @error="formatError = $event"
        />
        <LazyFilesWordFile
          v-else-if="pointer.kind === 'word' && pointer.ext === 'docx'"
          :ref="(el: unknown) => (format = el as FileFormatExpose | null)"
          :key="pointer.sha256"
          :pointer="pointer" :url="url" :load-bytes="loadBytes" :editing="editing" :compact="compact"
          @dirty="dirty = $event" @error="formatError = $event"
        />
        <LazyFilesDocFile
          v-else-if="pointer.kind === 'word'"
          :ref="(el: unknown) => (format = el as FileFormatExpose | null)"
          :key="pointer.sha256"
          :pointer="pointer" :url="url" :load-bytes="loadBytes" :editing="editing" :compact="compact"
          @dirty="dirty = $event" @error="formatError = $event"
        />
        <LazyFilesSlidesFile
          v-else-if="pointer.kind === 'slides'"
          :ref="(el: unknown) => (format = el as FileFormatExpose | null)"
          :key="pointer.sha256"
          :pointer="pointer" :url="url" :load-bytes="loadBytes" :editing="editing" :compact="compact"
          @dirty="dirty = $event" @error="formatError = $event"
        />
        <LazyFilesSheetFile
          v-else-if="pointer.kind === 'excel'"
          :ref="(el: unknown) => (format = el as FileFormatExpose | null)"
          :key="pointer.sha256"
          :pointer="pointer" :url="url" :load-bytes="loadBytes" :editing="editing" :compact="compact"
          @dirty="dirty = $event" @error="formatError = $event"
        />
        <LazyFilesTextFile
          v-else-if="pointer.kind === 'text'"
          :ref="(el: unknown) => (format = el as FileFormatExpose | null)"
          :key="pointer.sha256"
          :pointer="pointer" :url="url" :load-bytes="loadBytes" :editing="editing" :compact="compact"
          @dirty="dirty = $event" @error="formatError = $event"
        />
        <div v-else class="absolute inset-0 flex flex-col items-center justify-center gap-2 px-4 text-center">
          <UIcon :name="kindIcon" class="size-6 text-muted" />
          <p class="text-sm font-medium">{{ pointer.name }}</p>
          <p class="text-xs text-muted">{{ t('files.state.noPreview') }} {{ t('files.state.downloadInstead') }}</p>
          <UButton size="xs" color="neutral" variant="outline" icon="i-lucide-download" :label="t('files.toolbar.download')" @click="download" />
        </div>
      </template>
    </div>
    <UiConfirmModal
      v-model:open="discardOpen"
      :title="t('files.discardConfirm', { name: pointer.name })"
      :confirm-label="t('files.toolbar.discard')"
      confirm-icon="i-lucide-undo-2"
      :cancel-label="t('common.cancel')"
      @confirm="discardEdits"
    />
  </div>
</template>
