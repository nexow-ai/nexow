<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { EditorView, keymap } from '@codemirror/view'
import { EditorState, Compartment } from '@codemirror/state'
import { indentWithTab } from '@codemirror/commands'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { basicSetup } from 'codemirror'
import { javascript } from '@codemirror/lang-javascript'
import { oneDarkHighlightStyle, oneDarkTheme } from '@codemirror/theme-one-dark'
import { tags } from '@lezer/highlight'

// A real code editor for the widget source: CodeMirror 6 gives syntax
// highlighting, undo/redo (Ctrl+Z / Ctrl+Y), a search panel (Ctrl+F), line
// numbers and bracket matching out of the box via `basicSetup`. Theme follows
// the app's colour mode with explicit JS highlight colours in both modes.
const props = defineProps<{
  modelValue: string
  /** Shown when `modelValue` is empty — e.g. the starter skeleton for a new widget.
   *  Display-only until the user edits; never synced back to the parent on its own. */
  initialDoc?: string
}>()
const emit = defineEmits<{ 'update:modelValue': [string] }>()

function docText(value = props.modelValue) {
  return value || props.initialDoc || ''
}

const host = ref<HTMLElement | null>(null)
const view = shallowRef<EditorView | null>(null)
const themeCompartment = new Compartment()
const colorMode = useColorMode()

function lightHighlightStyle() {
  return HighlightStyle.define([
    { tag: tags.keyword, color: '#7c4dff' },
    { tag: [tags.name, tags.deleted, tags.character, tags.propertyName, tags.macroName], color: '#e45649' },
    { tag: [tags.function(tags.variableName), tags.labelName], color: '#4078f2' },
    { tag: [tags.color, tags.constant(tags.name), tags.standard(tags.name)], color: '#986801' },
    { tag: [tags.definition(tags.name), tags.separator], color: '#383a42' },
    { tag: [tags.typeName, tags.className, tags.number, tags.changed, tags.annotation, tags.modifier, tags.self, tags.namespace], color: '#c18401' },
    { tag: [tags.operator, tags.operatorKeyword, tags.url, tags.escape, tags.regexp, tags.link, tags.special(tags.string)], color: '#0184bc' },
    { tag: [tags.meta, tags.comment], color: '#a0a1a7' },
    { tag: tags.strong, fontWeight: 'bold' },
    { tag: tags.emphasis, fontStyle: 'italic' },
    { tag: tags.strikethrough, textDecoration: 'line-through' },
    { tag: tags.link, color: '#a0a1a7', textDecoration: 'underline' },
    { tag: tags.heading, fontWeight: 'bold', color: '#e45649' },
    { tag: [tags.atom, tags.bool, tags.special(tags.variableName)], color: '#986801' },
    { tag: [tags.processingInstruction, tags.string, tags.inserted], color: '#50a14f' },
    { tag: tags.invalid, color: '#e45649' }
  ])
}

// Light palette aligned with Shiki's material-theme-lighter (CodeBlock view).
const lightTheme = EditorView.theme({
  '&': { color: 'var(--ui-text)', backgroundColor: 'transparent' },
  '.cm-content': { caretColor: 'var(--ui-primary)' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--ui-primary)' },
  '.cm-gutters': { backgroundColor: 'transparent', color: 'var(--ui-text-dimmed)', border: 'none' },
  '.cm-activeLineGutter': { backgroundColor: 'color-mix(in oklch, var(--ui-bg-elevated) 80%, transparent)' },
  '.cm-activeLine': { backgroundColor: 'color-mix(in oklch, var(--ui-primary) 6%, transparent)' }
})

function themeExtension() {
  if (colorMode.value === 'dark') {
    return [
      oneDarkTheme,
      syntaxHighlighting(oneDarkHighlightStyle, { fallback: true })
    ]
  }
  return [
    lightTheme,
    syntaxHighlighting(lightHighlightStyle(), { fallback: true })
  ]
}

onMounted(() => {
  const state = EditorState.create({
    doc: docText(),
    extensions: [
      basicSetup,
      keymap.of([indentWithTab]),
      javascript({ jsx: true }),
      themeCompartment.of(themeExtension()),
      EditorView.theme({
        '&': { height: '100%', fontSize: '12px' },
        '.cm-scroller': { overflow: 'auto', fontFamily: 'ui-monospace, monospace' },
        '.cm-editor': { height: '100%' }
      }),
      EditorView.updateListener.of((u) => {
        if (u.docChanged) emit('update:modelValue', u.state.doc.toString())
      })
    ]
  })
  view.value = new EditorView({ state, parent: host.value! })
})

// Sync external doc changes (restore a version, regenerate) into the editor,
// but skip when the value already matches so we don't clobber the cursor.
watch(
  () => [props.modelValue, props.initialDoc] as const,
  () => {
    const v = view.value
    if (!v) return
    const next = docText()
    if (next === v.state.doc.toString()) return
    v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: next } })
  }
)

watch(
  () => colorMode.value,
  () => view.value?.dispatch({ effects: themeCompartment.reconfigure(themeExtension()) })
)

onBeforeUnmount(() => view.value?.destroy())
</script>

<template>
  <div
    ref="host"
    class="min-h-48 flex-1 overflow-hidden rounded-lg border border-default bg-default/40"
  />
</template>
