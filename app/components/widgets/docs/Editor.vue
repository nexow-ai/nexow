<script setup lang="ts">
// Editing a widget's docs by hand: a rich editor over the markdown (Nuxt UI's UEditor, the
// same Tiptap the Word files use), pages to add / rename / delete, pictures and videos
// dropped, pasted or picked straight into the text, and ```mermaid diagrams.
//
// What is SAVED is plain markdown in the widget's tree — README.md and docs/*.md — committed
// as ONE version with the files it embeds (~/widgets/docsEdit through the panel's saveDocs).
// The editor shows a picture by a URL the browser can load, so every `assets/…` reference is
// swapped for one on the way in and back on the way out (~/widgets/docsMedia); nothing
// signed, expiring or device-only is ever written into a doc.
//
// A page is only rewritten when someone actually changed it: Tiptap re-serializes markdown
// in its own style (`-` bullets, spacing), and saving an untouched README in that style would
// commit a "change" nobody made.
import type { Editor } from '@tiptap/vue-3'
import type { EditorCustomHandlers, EditorToolbarItem } from '@nuxt/ui'
import { README_PATH, DOCS_DIR, docFiles, strayDocFiles } from '~/widgets/docs'
import { docAssetKind, docAssetRefs, fromEditorMarkdown, toEditorMarkdown } from '~/widgets/docsMedia'
import { docPagePath, type DocsChange } from '~/widgets/docsEdit'
import { assetDisplayPath, assetExtensions, assetKindOf, assetPathFor, findAsset, serializePointer, type AssetPointer } from '~/widgets/assets'
import { assetUrl, putAsset } from '~/widgets/assetStore'
import { assetErrorMessage } from '~/files/fileWidgetTree'
import type { WidgetFile } from '~/widgets/files'
import { useFilePicker } from '~/composables/native/useFilePicker'
import WordLinkPopover from '~/components/files/word/WordLinkPopover.vue'

const props = defineProps<{
  widgetId: string
  /** The tree of the version being edited (the rail's pick). */
  files: readonly WidgetFile[]
  /** The page to open on. */
  path: string
  /** Commit the edit; resolves to an error message, or null when it was saved. */
  save: (change: DocsChange) => Promise<string | null>
}>()

const emit = defineEmits<{ done: [path: string] }>()

const { t } = useI18n({ useScope: 'global' })
const toast = useToast()
const { openFiles } = useFilePicker()

interface Page {
  /** Where the page was when the editor opened (null: added here). */
  origPath: string | null
  path: string
  /** The markdown as the editor holds it (asset URLs swapped in). */
  text: string
  touched: boolean
}

const pages = ref<Page[]>([])
const removed = ref<string[]>([])
const activePath = ref(props.path)
const staged = ref<Array<{ path: string; pointer: AssetPointer }>>([])
/** Every URL the editor was handed for an `assets/…` file → that file's path. */
const urls = new Map<string, string>()
const preparing = ref(true)
const saving = ref(false)
const uploading = ref(0)
const mode = ref<'edit' | 'preview'>('edit')
const confirmDiscard = ref(false)

const active = computed(() => pages.value.find((p) => p.path === activePath.value) ?? null)
const dirty = computed(() =>
  removed.value.length > 0
  || staged.value.length > 0
  || pages.value.some((p) => p.touched || p.origPath === null || p.origPath !== p.path)
)

/** A video in the editor: a still with its name on it (Tiptap shows images, not players).
 *  base64, so the markdown serializer carries it untouched and it maps back exactly. */
function videoPlaceholder(path: string): string {
  const name = path.split('/').pop() ?? path
  const safe = name.replace(/[<>&"']/g, '')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="270" viewBox="0 0 480 270"><rect width="480" height="270" rx="12" fill="#1f2937"/><circle cx="240" cy="120" r="34" fill="#ffffff" fill-opacity="0.9"/><path d="M230 102 L258 120 L230 138 Z" fill="#1f2937"/><text x="240" y="200" font-family="sans-serif" font-size="16" fill="#e5e7eb" text-anchor="middle">${safe}</text></svg>`
  const bytes = new TextEncoder().encode(svg)
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return `data:image/svg+xml;base64,${btoa(bin)}`
}

// ---- Open: every page, with its pictures resolved for the editor --------------------------
async function prepare(): Promise<void> {
  preparing.value = true
  const tree = [...props.files]
  const docs = [...docFiles(tree), ...strayDocFiles(tree)]
  const refs = [...new Set(docs.flatMap((d) => docAssetRefs(d.code)))]
  const resolved = new Map<string, string>()
  await Promise.all(refs.map(async (ref) => {
    const asset = findAsset(tree, ref)
    if (!asset) return
    const url = docAssetKind(ref) === 'video' ? videoPlaceholder(ref) : await assetUrl(asset.pointer).catch(() => null)
    if (url) resolved.set(ref, url)
  }))
  const list: Page[] = docs.map((d) => {
    const { markdown, urls: map } = toEditorMarkdown(d.code, (ref) => resolved.get(ref))
    for (const [u, p] of map) urls.set(u, p)
    return { origPath: d.path, path: d.path, text: markdown, touched: false }
  })
  // A widget with no docs yet starts on an empty README.
  if (!list.some((p) => p.path === README_PATH)) {
    list.unshift({ origPath: null, path: README_PATH, text: '', touched: false })
  }
  pages.value = list
  if (!list.some((p) => p.path === activePath.value)) activePath.value = list[0]!.path
  preparing.value = false
}
onMounted(() => { void prepare() })

// ---- Editing ------------------------------------------------------------------------------
const editorRef = ref<{ editor?: Editor } | null>(null)

function onText(value: string): void {
  const page = active.value
  if (page) page.text = value
}
/** Something the person did (a key, a paste, a toolbar click) — the page is theirs now. */
function touch(): void {
  const page = active.value
  if (page) page.touched = true
  confirmDiscard.value = false
}

function label(path: string): string {
  return path.startsWith(`${DOCS_DIR}/`) ? path.slice(DOCS_DIR.length + 1) : path
}

// ---- Pages --------------------------------------------------------------------------------
const newTitle = ref('')
const newOpen = ref(false)
function addPage(): void {
  const path = docPagePath(newTitle.value)
  if (!path) return
  if (pages.value.some((p) => p.path === path)) {
    activePath.value = path
  } else {
    pages.value = [...pages.value, { origPath: null, path, text: `# ${newTitle.value.trim()}\n\n`, touched: true }]
    activePath.value = path
  }
  newTitle.value = ''
  newOpen.value = false
}

const renameTo = ref('')
const renameOpen = ref(false)
watch(renameOpen, (open) => { if (open) renameTo.value = label(activePath.value).replace(/\.md$/, '') })
function renamePage(): void {
  const page = active.value
  const path = docPagePath(renameTo.value)
  if (!page || !path || page.path === README_PATH) return
  if (pages.value.some((p) => p.path === path && p !== page)) {
    toast.add({ title: t('widget.docs.editor.pageExists'), color: 'warning' })
    return
  }
  page.path = path
  activePath.value = path
  renameOpen.value = false
}

function deletePage(): void {
  const page = active.value
  if (!page || page.path === README_PATH) return
  if (page.origPath) removed.value = [...removed.value, page.origPath]
  pages.value = pages.value.filter((p) => p !== page)
  activePath.value = pages.value[0]?.path ?? README_PATH
}

// ---- Pictures & videos --------------------------------------------------------------------
const MEDIA_EXTENSIONS = assetExtensions(['image', 'video'])

async function addMedia(list: File[]): Promise<void> {
  const editor = editorRef.value?.editor
  for (const file of list) {
    const kind = assetKindOf(file)
    if (kind !== 'image' && kind !== 'video') {
      toast.add({ title: t('widget.docs.editor.mediaUnsupported', { name: file.name }), color: 'warning' })
      continue
    }
    uploading.value++
    try {
      const pointer = await putAsset(file, { name: file.name })
      const pointerPath = assetPathFor(pointer.name, pointer.ext, pointer.sha256)
      const display = assetDisplayPath(pointerPath)
      staged.value = [...staged.value.filter((s) => s.path !== pointerPath), { path: pointerPath, pointer }]
      const src = kind === 'video' ? videoPlaceholder(display) : URL.createObjectURL(file)
      urls.set(src, display)
      editor?.chain().focus().setImage({ src, alt: file.name.replace(/\.[^.]+$/, '') }).run()
      touch()
    } catch (err) {
      toast.add({ title: assetErrorMessage(err, t, file.name), color: 'error', icon: 'i-lucide-triangle-alert' })
    } finally {
      uploading.value--
    }
  }
}

async function pickMedia(): Promise<void> {
  const picked = await openFiles({
    mimeType: 'application/octet-stream',
    extensions: MEDIA_EXTENSIONS.map((e) => `.${e}`),
    multiple: true,
    pickerId: 'widget-docs-media'
  })
  if (picked.length) await addMedia(picked)
}

function mediaFiles(data: DataTransfer | null): File[] {
  return [...(data?.files ?? [])].filter((f) => {
    const kind = assetKindOf(f)
    return kind === 'image' || kind === 'video'
  })
}
function onDrop(e: DragEvent): void {
  const files = mediaFiles(e.dataTransfer)
  if (!files.length) return
  e.preventDefault()
  e.stopPropagation()
  void addMedia(files)
}
function onPaste(e: ClipboardEvent): void {
  const files = mediaFiles(e.clipboardData)
  if (!files.length) {
    touch()
    return
  }
  e.preventDefault()
  e.stopPropagation()
  void addMedia(files)
}

// ---- Toolbar ------------------------------------------------------------------------------
const DIAGRAM_SAMPLE = 'flowchart LR\n  Data[Data source] --> Widget\n  Widget --> Chart'

const handlers = {
  docsMedia: {
    canExecute: () => true,
    execute: (editor: Editor) => {
      void pickMedia()
      return editor.chain()
    },
    isActive: () => false,
    isDisabled: undefined
  },
  docsDiagram: {
    canExecute: (editor: Editor) => editor.can().insertContent({ type: 'codeBlock' }),
    execute: (editor: Editor) => {
      touch()
      return editor.chain().focus().insertContent({
        type: 'codeBlock',
        attrs: { language: 'mermaid' },
        content: [{ type: 'text', text: DIAGRAM_SAMPLE }]
      })
    },
    isActive: () => false,
    isDisabled: undefined
  }
} satisfies EditorCustomHandlers

const tip = (key: string) => ({ text: t(`widget.docs.editor.toolbar.${key}`) })

const items = computed(() => [
  [
    { kind: 'undo', icon: 'i-lucide-undo-2', tooltip: tip('undo'), 'aria-label': t('widget.docs.editor.toolbar.undo') },
    { kind: 'redo', icon: 'i-lucide-redo-2', tooltip: tip('redo'), 'aria-label': t('widget.docs.editor.toolbar.redo') }
  ],
  [{
    icon: 'i-lucide-heading',
    tooltip: tip('style'),
    'aria-label': t('widget.docs.editor.toolbar.style'),
    content: { align: 'start' },
    items: [
      { kind: 'paragraph', icon: 'i-lucide-pilcrow', label: t('widget.docs.editor.toolbar.paragraph') },
      { kind: 'heading', level: 1, icon: 'i-lucide-heading-1', label: t('widget.docs.editor.toolbar.heading', { level: 1 }) },
      { kind: 'heading', level: 2, icon: 'i-lucide-heading-2', label: t('widget.docs.editor.toolbar.heading', { level: 2 }) },
      { kind: 'heading', level: 3, icon: 'i-lucide-heading-3', label: t('widget.docs.editor.toolbar.heading', { level: 3 }) }
    ]
  }],
  [
    { kind: 'mark', mark: 'bold', icon: 'i-lucide-bold', tooltip: tip('bold'), 'aria-label': t('widget.docs.editor.toolbar.bold') },
    { kind: 'mark', mark: 'italic', icon: 'i-lucide-italic', tooltip: tip('italic'), 'aria-label': t('widget.docs.editor.toolbar.italic') },
    { kind: 'mark', mark: 'strike', icon: 'i-lucide-strikethrough', tooltip: tip('strike'), 'aria-label': t('widget.docs.editor.toolbar.strike') },
    { kind: 'mark', mark: 'code', icon: 'i-lucide-code', tooltip: tip('code'), 'aria-label': t('widget.docs.editor.toolbar.code') }
  ],
  [
    { kind: 'bulletList', icon: 'i-lucide-list', tooltip: tip('bulletList'), 'aria-label': t('widget.docs.editor.toolbar.bulletList') },
    { kind: 'orderedList', icon: 'i-lucide-list-ordered', tooltip: tip('orderedList'), 'aria-label': t('widget.docs.editor.toolbar.orderedList') },
    { kind: 'blockquote', icon: 'i-lucide-text-quote', tooltip: tip('quote'), 'aria-label': t('widget.docs.editor.toolbar.quote') },
    { kind: 'codeBlock', icon: 'i-lucide-square-code', tooltip: tip('codeBlock'), 'aria-label': t('widget.docs.editor.toolbar.codeBlock') }
  ],
  [
    { slot: 'link' as const, icon: 'i-lucide-link' },
    { kind: 'docsMedia', icon: 'i-lucide-image-plus', tooltip: tip('media'), 'aria-label': t('widget.docs.editor.toolbar.media') },
    { kind: 'docsDiagram', icon: 'i-lucide-workflow', tooltip: tip('diagram'), 'aria-label': t('widget.docs.editor.toolbar.diagram') }
  ]
] satisfies EditorToolbarItem<typeof handlers>[][])

const DOC_STYLES = [
  '*:my-2 [&_p]:leading-relaxed [&_li]:my-0.5 [&_img]:max-w-full [&_img]:rounded-md',
  '[&_pre]:rounded-md [&_pre]:bg-elevated [&_pre]:p-2 [&_pre]:text-xs'
].join(' ')

// ---- Preview: the page as it will read, diagrams and pictures included ---------------------
const previewSource = computed(() => (active.value ? fromEditorMarkdown(active.value.text, urls) : ''))
const previewFiles = computed<WidgetFile[]>(() => [
  ...props.files.filter((f) => !staged.value.some((s) => s.path === f.path)),
  ...staged.value.map((s) => ({ path: s.path, code: serializePointer(s.pointer) }))
])

// ---- Save / cancel ------------------------------------------------------------------------
async function onSave(): Promise<void> {
  if (saving.value || uploading.value) return
  const change: DocsChange = {
    rename: pages.value
      .filter((p) => p.origPath && p.origPath !== p.path)
      .map((p) => ({ from: p.origPath!, to: p.path })),
    remove: removed.value,
    pages: pages.value
      .filter((p) => p.touched || p.origPath === null)
      .map((p) => ({ path: p.path, text: fromEditorMarkdown(p.text, urls) })),
    // Only what a saved page still shows: a picture added and then deleted again is left out.
    put: staged.value.filter((s) => pages.value.some((p) => fromEditorMarkdown(p.text, urls).includes(assetDisplayPath(s.path))))
  }
  saving.value = true
  try {
    const error = await props.save(change)
    if (error) {
      toast.add({ title: t('widget.docs.editor.saveFailed'), description: error, color: 'error', icon: 'i-lucide-triangle-alert' })
      return
    }
    toast.add({ title: t('widget.docs.editor.saved'), color: 'success', icon: 'i-lucide-check' })
    emit('done', activePath.value)
  } finally {
    saving.value = false
  }
}

function onCancel(): void {
  if (dirty.value && !confirmDiscard.value) {
    confirmDiscard.value = true
    return
  }
  emit('done', active.value?.origPath ?? props.path)
}

onBeforeUnmount(() => {
  for (const url of urls.keys()) if (url.startsWith('blob:')) URL.revokeObjectURL(url)
})
</script>

<template>
  <div class="docs-editor flex min-h-0 min-w-0 flex-1 flex-col gap-2">
    <!-- Pages + what can be done to them -->
    <div class="flex shrink-0 flex-wrap items-center gap-1">
      <div class="docs-switch flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
        <UButton
          v-for="page in pages"
          :key="page.path"
          size="3xs"
          :color="page.path === activePath ? 'primary' : 'neutral'"
          :variant="page.path === activePath ? 'soft' : 'ghost'"
          class="shrink-0 font-mono"
          :icon="page.path === README_PATH ? 'i-lucide-book-open' : 'i-lucide-file-text'"
          :label="label(page.path) + (page.touched || page.origPath !== page.path ? ' •' : '')"
          @click="activePath = page.path"
        />
        <UPopover v-model:open="newOpen" :content="{ align: 'start', sideOffset: 6 }" :ui="{ content: 'w-64 p-2' }">
          <UButton size="3xs" color="neutral" variant="ghost" icon="i-lucide-file-plus" :label="t('widget.docs.editor.newPage')" class="shrink-0" />
          <template #content>
            <form class="flex items-center gap-1.5" @submit.prevent="addPage">
              <UInput v-model="newTitle" size="xs" class="flex-1" autofocus :placeholder="t('widget.docs.editor.newPagePlaceholder')" />
              <UButton size="xs" type="submit" :disabled="!docPagePath(newTitle)" :label="t('widget.docs.editor.add')" />
            </form>
          </template>
        </UPopover>
      </div>

      <template v-if="active && active.path !== README_PATH">
        <UPopover v-model:open="renameOpen" :content="{ align: 'end', sideOffset: 6 }" :ui="{ content: 'w-64 p-2' }">
          <UButton size="3xs" color="neutral" variant="ghost" icon="i-lucide-pencil-line" :aria-label="t('widget.docs.editor.rename')" :title="t('widget.docs.editor.rename')" />
          <template #content>
            <form class="flex items-center gap-1.5" @submit.prevent="renamePage">
              <UInput v-model="renameTo" size="xs" class="flex-1" autofocus />
              <UButton size="xs" type="submit" :disabled="!docPagePath(renameTo)" :label="t('widget.docs.editor.rename')" />
            </form>
          </template>
        </UPopover>
        <UButton size="3xs" color="error" variant="ghost" icon="i-lucide-trash-2" :aria-label="t('widget.docs.editor.deletePage')" :title="t('widget.docs.editor.deletePage')" @click="deletePage" />
      </template>
    </div>

    <div class="flex shrink-0 items-center gap-2">
      <UTabs
        v-model="mode"
        size="xs"
        variant="link"
        :content="false"
        :items="[
          { value: 'edit', label: t('widget.docs.editor.edit'), icon: 'i-lucide-pencil' },
          { value: 'preview', label: t('widget.docs.editor.preview'), icon: 'i-lucide-eye' }
        ]"
        class="min-w-0"
      />
      <span v-if="uploading" class="flex items-center gap-1 text-[11px] text-muted">
        <UIcon name="i-lucide-loader-circle" class="size-3 animate-spin" />{{ t('widget.docs.editor.uploading') }}
      </span>
      <div class="ml-auto flex items-center gap-1.5">
        <UButton
          size="xs"
          color="neutral"
          :variant="confirmDiscard ? 'soft' : 'ghost'"
          :label="confirmDiscard ? t('widget.docs.editor.discard') : t('widget.docs.editor.cancel')"
          @click="onCancel"
        />
        <UButton
          size="xs"
          icon="i-lucide-save"
          :loading="saving"
          :disabled="!dirty || uploading > 0 || preparing"
          :label="t('widget.docs.editor.save')"
          data-testid="docs-save"
          @click="onSave"
        />
      </div>
    </div>

    <div v-if="preparing" class="flex min-h-0 flex-1 items-center justify-center text-xs text-muted">
      <UIcon name="i-lucide-loader-circle" class="mr-1.5 size-3.5 animate-spin" />{{ t('widget.docs.editor.preparing') }}
    </div>

    <div
      v-else-if="mode === 'edit' && active"
      class="min-h-0 flex-1 overflow-y-auto rounded-lg border border-default bg-default"
      @keydown="touch"
      @cut="touch"
      @drop.capture="onDrop"
      @paste.capture="onPaste"
    >
      <UEditor
        :key="activePath"
        ref="editorRef"
        v-slot="{ editor }"
        :model-value="active.text"
        content-type="markdown"
        :handlers="handlers"
        :image="{ inline: false, allowBase64: true }"
        :mention="false"
        :placeholder="t('widget.docs.editor.placeholder')"
        class="flex min-h-full flex-col"
        :ui="{ content: 'flex-1 px-3 py-2', base: DOC_STYLES }"
        @update:model-value="onText"
      >
        <UEditorToolbar
          :editor="editor"
          :items="items"
          class="sticky top-0 z-10 overflow-x-auto border-b border-default bg-default/95 px-1.5 py-1 backdrop-blur"
          @click.capture="touch"
        >
          <template #link>
            <WordLinkPopover :editor="editor" />
          </template>
        </UEditorToolbar>
      </UEditor>
    </div>

    <div v-else-if="active" class="min-h-0 flex-1 overflow-y-auto rounded-lg border border-default bg-default/40 p-3">
      <CodeMarkdownBody v-if="previewSource.trim()" :source="previewSource" :files="previewFiles" />
      <p v-else class="text-xs text-muted">{{ t('widget.docs.fileEmpty') }}</p>
    </div>
  </div>
</template>

<style scoped>
.docs-switch {
  scrollbar-width: none;
}
.docs-switch::-webkit-scrollbar {
  display: none;
}
</style>
