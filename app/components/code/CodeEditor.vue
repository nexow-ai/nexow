<script setup lang="ts">
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { css } from '@codemirror/lang-css'
import { javascript } from '@codemirror/lang-javascript'
import { json } from '@codemirror/lang-json'
import { markdown } from '@codemirror/lang-markdown'
import { bracketMatching, HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { Compartment, EditorState } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { tags as t } from '@lezer/highlight'
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'

// CodeMirror gives us one real editable surface, so syntax colours don't depend
// on a separate Shiki backdrop that can drift from the textarea scroll height.
const props = defineProps<{
  modelValue: string
  /** Shown when `modelValue` is empty — display-only until the user focuses/edits. */
  initialDoc?: string
  /** `javascript` (default), `markdown`, `json` or `css` get their own mode; anything else
   *  is plain text. Fixed for the life of the editor, so callers `:key` it by file. */
  language?: string
}>()
const emit = defineEmits<{ 'update:modelValue': [string] }>()

const editorHost = ref<HTMLElement | null>(null)
const editorView = shallowRef<EditorView | null>(null)
let applyingExternalChange = false
const { t: uiText } = useI18n({ useScope: 'global' })
const wrapLines = ref(true)
const wrapping = new Compartment()
watch(wrapLines, value => editorView.value?.dispatch({ effects: wrapping.reconfigure(value ? EditorView.lineWrapping : []) }))

const editorValue = computed(() => props.modelValue || props.initialDoc || '')

const codeHighlightStyle = HighlightStyle.define([
  { tag: [t.keyword, t.operatorKeyword], color: '#9d6bff' },
  { tag: [t.name, t.variableName], color: '#7aa2f7' },
  { tag: [t.definition(t.variableName), t.function(t.variableName), t.function(t.propertyName)], color: '#20b8b4' },
  { tag: [t.propertyName, t.attributeName], color: '#46a5d9' },
  { tag: [t.string, t.special(t.string)], color: '#45a36f' },
  { tag: [t.number, t.bool, t.null], color: '#d38b2f' },
  { tag: [t.comment], color: '#8aa0b5', fontStyle: 'italic' },
  { tag: [t.operator, t.punctuation, t.separator], color: '#7c8797' },
  { tag: [t.className, t.typeName], color: '#c17fe0' },
  { tag: [t.invalid], color: '#d94f68' }
])

const editorTheme = EditorView.theme({
  '&': {
    height: '100%',
    minHeight: '0',
    background: 'transparent',
    color: 'var(--ui-text-highlighted)'
  },
  '&.cm-focused': {
    outline: 'none'
  },
  '.cm-scroller': {
    overflow: 'auto',
    fontFamily: 'ui-monospace, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
    fontSize: '11px',
    lineHeight: '1.625'
  },
  '.cm-content': {
    minHeight: '100%',
    padding: '8px 8px 40px 8px',
    caretColor: 'var(--ui-primary)'
  },
  '.cm-line': {
    padding: '0'
  },
  '.cm-cursor': {
    borderLeftColor: 'var(--ui-primary)'
  },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': {
    backgroundColor: 'color-mix(in oklch, var(--ui-primary) 28%, transparent)'
  },
  '.cm-panels, .cm-searchMatch, .cm-searchMatch-selected': {
    backgroundColor: 'var(--ui-bg-elevated)'
  }
})

function selectAll(view: EditorView) {
  view.dispatch({
    selection: { anchor: 0, head: view.state.doc.length },
    scrollIntoView: false
  })
  return true
}

function seedIfNeeded() {
  if (!props.modelValue.trim() && props.initialDoc) {
    emit('update:modelValue', props.initialDoc)
  }
}

const languageSupport = (() => {
  switch (props.language) {
    case 'markdown': return markdown()
    case 'json': return json()
    case 'css': return css()
    case undefined:
    case 'javascript': return javascript({ jsx: true, typescript: true })
    default: return null
  }
})()
const extensions = [
  history(),
  wrapping.of(EditorView.lineWrapping),
  bracketMatching(),
  ...(languageSupport ? [languageSupport] : []),
  syntaxHighlighting(codeHighlightStyle),
  EditorState.tabSize.of(2),
  EditorView.domEventHandlers({
    focus: () => {
      seedIfNeeded()
    }
  }),
  EditorView.updateListener.of((update) => {
    if (!update.docChanged || applyingExternalChange) return
    emit('update:modelValue', update.state.doc.toString())
  }),
  keymap.of([
    {
      key: 'Ctrl-a',
      mac: 'Cmd-a',
      run: selectAll
    },
    {
      key: 'Meta-a',
      run: selectAll
    },
    indentWithTab,
    ...defaultKeymap,
    ...historyKeymap
  ]),
  editorTheme
]

onMounted(() => {
  if (!editorHost.value) return
  editorView.value = new EditorView({
    parent: editorHost.value,
    state: EditorState.create({
      doc: editorValue.value,
      extensions
    })
  })
})

onBeforeUnmount(() => {
  editorView.value?.destroy()
  editorView.value = null
})

watch(editorValue, (value) => {
  const view = editorView.value
  if (!view || view.state.doc.toString() === value) return
  applyingExternalChange = true
  view.dispatch({
    changes: { from: 0, to: view.state.doc.length, insert: value }
  })
  applyingExternalChange = false
})
</script>

<template>
  <div class="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-default bg-default/40">
    <div class="flex shrink-0 justify-end border-b border-default px-1 py-0.5">
      <button type="button" class="rounded px-2 py-1 text-xs text-muted hover:bg-elevated focus-visible:outline-2 focus-visible:outline-primary" :aria-pressed="wrapLines" @click="wrapLines = !wrapLines">
        {{ uiText('widget.code.wrapLines') }}
      </button>
    </div>
    <div ref="editorHost" class="code-editor-host min-h-0 min-w-0 w-full flex-1" />
  </div>
</template>

<style scoped>
.code-editor-host :deep(.cm-editor) {
  height: 100%;
  min-height: 0;
}
</style>

<style scoped>
.code-editor-host :deep(.cm-scroller) { max-width: 100%; }
.code-editor-host :deep(.cm-lineWrapping) { overflow-wrap: anywhere; }
</style>
