<script setup lang="ts">
// The Word file's editing surface: Nuxt UI's editor (Tiptap) over mammoth's HTML of the
// document, with a Word-shaped toolbar. Loaded only when someone edits, so viewers never
// download Tiptap. The parent reads the result with getJSON() and turns it into a .docx.
import { computed, ref, watch } from 'vue'
import type { Editor, JSONContent } from '@tiptap/vue-3'
import type { Node as PMNode } from '@tiptap/pm/model'
import type { EditorCustomHandlers, EditorToolbarItem } from '@nuxt/ui'
import { canRunTableAction, runTableAction, wordTableExtensions, type WordTableAction } from '~/files/wordTable'
import WordLinkPopover from './WordLinkPopover.vue'

const props = withDefaults(defineProps<{
  /** The document as HTML (mammoth's). Read once, when the editor is created. */
  html: string
  compact?: boolean
}>(), { compact: false })

const emit = defineEmits<{ dirty: [dirty: boolean] }>()

const { t } = useI18n({ useScope: 'global' })

const editorRef = ref<{ editor?: Editor } | null>(null)

// Dirty = the document differs from what was loaded, so undoing back to it clears Save.
// Comparing ProseMirror nodes is structural and shares unchanged subtrees, so it stays
// cheap even with large inline images (serialising them on every keystroke would not).
let initial: PMNode | null = null
watch(() => editorRef.value?.editor, (editor) => {
  if (editor && !initial) initial = editor.state.doc
}, { immediate: true })

function onUpdate() {
  const editor = editorRef.value?.editor
  if (editor && initial) emit('dirty', !editor.state.doc.eq(initial))
}

function tableHandler(action: WordTableAction) {
  return {
    canExecute: (editor: Editor) => canRunTableAction(editor, action),
    // The toolbar runs the chain it gets back; the action has already dispatched its own.
    execute: (editor: Editor) => {
      runTableAction(editor, action)
      return editor.chain()
    },
    isActive: () => false,
    isDisabled: undefined
  }
}

const handlers = {
  tableInsert: tableHandler('insert'),
  tableAddRow: tableHandler('addRow'),
  tableAddColumn: tableHandler('addColumn'),
  tableDeleteRow: tableHandler('deleteRow'),
  tableDeleteColumn: tableHandler('deleteColumn'),
  tableDelete: tableHandler('deleteTable')
} satisfies EditorCustomHandlers

const tip = (key: string) => ({ text: t(`files.word.toolbar.${key}`) })

const items = computed(() => [
  [
    { kind: 'undo', icon: 'i-lucide-undo-2', tooltip: tip('undo'), 'aria-label': t('files.word.toolbar.undo') },
    { kind: 'redo', icon: 'i-lucide-redo-2', tooltip: tip('redo'), 'aria-label': t('files.word.toolbar.redo') }
  ],
  [{
    icon: 'i-lucide-heading',
    tooltip: tip('style'),
    'aria-label': t('files.word.toolbar.style'),
    content: { align: 'start' },
    items: [
      { kind: 'paragraph', icon: 'i-lucide-pilcrow', label: t('files.word.toolbar.paragraph') },
      { kind: 'heading', level: 1, icon: 'i-lucide-heading-1', label: t('files.word.toolbar.heading', { level: 1 }) },
      { kind: 'heading', level: 2, icon: 'i-lucide-heading-2', label: t('files.word.toolbar.heading', { level: 2 }) },
      { kind: 'heading', level: 3, icon: 'i-lucide-heading-3', label: t('files.word.toolbar.heading', { level: 3 }) }
    ]
  }],
  [
    { kind: 'mark', mark: 'bold', icon: 'i-lucide-bold', tooltip: tip('bold'), 'aria-label': t('files.word.toolbar.bold') },
    { kind: 'mark', mark: 'italic', icon: 'i-lucide-italic', tooltip: tip('italic'), 'aria-label': t('files.word.toolbar.italic') },
    { kind: 'mark', mark: 'underline', icon: 'i-lucide-underline', tooltip: tip('underline'), 'aria-label': t('files.word.toolbar.underline') },
    { kind: 'mark', mark: 'strike', icon: 'i-lucide-strikethrough', tooltip: tip('strike'), 'aria-label': t('files.word.toolbar.strike') }
  ],
  [
    { kind: 'bulletList', icon: 'i-lucide-list', tooltip: tip('bulletList'), 'aria-label': t('files.word.toolbar.bulletList') },
    { kind: 'orderedList', icon: 'i-lucide-list-ordered', tooltip: tip('orderedList'), 'aria-label': t('files.word.toolbar.orderedList') }
  ],
  [
    { slot: 'link' as const, icon: 'i-lucide-link' },
    {
      icon: 'i-lucide-table',
      tooltip: tip('table'),
      'aria-label': t('files.word.toolbar.table'),
      content: { align: 'end' },
      items: [
        [{ kind: 'tableInsert', icon: 'i-lucide-table', label: t('files.word.toolbar.tableInsert') }],
        [
          { kind: 'tableAddRow', icon: 'i-lucide-between-horizontal-end', label: t('files.word.toolbar.tableAddRow') },
          { kind: 'tableAddColumn', icon: 'i-lucide-between-vertical-end', label: t('files.word.toolbar.tableAddColumn') }
        ],
        [
          { kind: 'tableDeleteRow', icon: 'i-lucide-rows-3', label: t('files.word.toolbar.tableDeleteRow') },
          { kind: 'tableDeleteColumn', icon: 'i-lucide-columns-3', label: t('files.word.toolbar.tableDeleteColumn') },
          { kind: 'tableDelete', icon: 'i-lucide-trash-2', label: t('files.word.toolbar.tableDelete'), color: 'error' as const }
        ]
      ]
    }
  ]
] satisfies EditorToolbarItem<typeof handlers>[][])

// The editor's base styles are a blog's; a document wants tighter blocks, real tables and
// images that sit in the line like Word's do.
const DOC_STYLES = [
  '*:my-3 [&_p]:leading-relaxed [&_li]:my-0.5 [&_img]:inline-block [&_img]:align-bottom',
  '[&_.word-table]:my-3 [&_.word-table]:overflow-x-auto [&_table]:w-full [&_table]:border-collapse [&_table]:text-sm',
  '[&_:is(td,th)]:border [&_:is(td,th)]:border-accented [&_:is(td,th)]:px-2 [&_:is(td,th)]:py-1 [&_:is(td,th)]:align-top',
  '[&_:is(td,th)>*]:my-1 [&_th]:bg-elevated [&_th]:text-start [&_th]:font-semibold'
].join(' ')

const baseClass = computed(() => props.compact
  ? `min-h-full bg-default px-4 py-4 sm:px-6 ${DOC_STYLES}`
  : `mx-auto my-4 min-h-[60vh] w-full max-w-[816px] rounded-sm bg-default px-5 py-6 shadow-sm ring-1 ring-default sm:my-6 sm:px-14 sm:py-12 ${DOC_STYLES}`)

defineExpose({
  getJSON: (): JSONContent | null => editorRef.value?.editor?.getJSON() ?? null
})
</script>

<template>
  <div class="h-full overflow-y-auto" :class="compact ? 'bg-default' : 'bg-muted'">
    <!-- `content-type="json"` with an HTML string: Tiptap parses the HTML once at creation,
         and the editor reports changes as JSON instead of re-serialising HTML per keystroke. -->
    <UEditor
      ref="editorRef"
      v-slot="{ editor }"
      :model-value="html"
      content-type="json"
      :extensions="wordTableExtensions"
      :handlers="handlers"
      :starter-kit="{ trailingNode: false }"
      :image="{ inline: true, allowBase64: true }"
      :mention="false"
      class="flex min-h-full flex-col"
      :ui="{ content: 'flex-1 px-2 sm:px-4', base: baseClass }"
      @update:model-value="onUpdate"
    >
      <UEditorToolbar
        :editor="editor"
        :items="items"
        class="sticky top-0 z-10 overflow-x-auto border-b border-default bg-default/95 px-2 py-1 backdrop-blur"
      >
        <template #link>
          <WordLinkPopover :editor="editor" />
        </template>
      </UEditorToolbar>
    </UEditor>
  </div>
</template>
