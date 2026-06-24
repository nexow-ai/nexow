<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { EditorView, keymap } from '@codemirror/view'
import { EditorState, Compartment } from '@codemirror/state'
import { indentWithTab } from '@codemirror/commands'
import { basicSetup } from 'codemirror'
import { javascript } from '@codemirror/lang-javascript'
import { oneDark } from '@codemirror/theme-one-dark'

// A real code editor for the widget source: CodeMirror 6 gives syntax
// highlighting, undo/redo (Ctrl+Z / Ctrl+Y), a search panel (Ctrl+F), line
// numbers and bracket matching out of the box via `basicSetup`. Theme follows
// the app's colour mode.
const props = defineProps<{ modelValue: string }>()
const emit = defineEmits<{ 'update:modelValue': [string] }>()

const host = ref<HTMLElement | null>(null)
const view = shallowRef<EditorView | null>(null)
const themeCompartment = new Compartment()
const colorMode = useColorMode()

function themeExtension() {
  // Light mode uses CodeMirror's default highlight style; dark uses One Dark.
  return colorMode.value === 'dark' ? oneDark : []
}

onMounted(() => {
  const state = EditorState.create({
    doc: props.modelValue,
    extensions: [
      basicSetup,
      keymap.of([indentWithTab]),
      javascript(),
      themeCompartment.of(themeExtension()),
      EditorView.theme({
        '&': { height: '100%', fontSize: '12px' },
        '.cm-scroller': { overflow: 'auto', fontFamily: 'ui-monospace, monospace' }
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
  () => props.modelValue,
  (val) => {
    const v = view.value
    if (!v || val === v.state.doc.toString()) return
    v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: val } })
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
