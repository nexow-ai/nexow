<script setup lang="ts">
import { computed, ref } from 'vue'

// Shiki-highlighted code editor — Nuxt UI ProsePre colours via a backdrop layer,
// transparent textarea on top for editing. Avoids CodeMirror's flat-gray token bug.
const props = defineProps<{
  modelValue: string
  /** Shown when `modelValue` is empty — display-only until the user focuses/edits. */
  initialDoc?: string
}>()
const emit = defineEmits<{ 'update:modelValue': [string] }>()

const textarea = ref<HTMLTextAreaElement | null>(null)
const backdrop = ref<HTMLElement | null>(null)

const highlightCode = computed(() => props.modelValue || props.initialDoc || '')

function syncScroll() {
  const ta = textarea.value
  const bg = backdrop.value
  if (!ta || !bg) return
  bg.scrollTop = ta.scrollTop
  bg.scrollLeft = ta.scrollLeft
}

function seedIfNeeded() {
  if (!props.modelValue.trim() && props.initialDoc) {
    emit('update:modelValue', props.initialDoc)
  }
}

function onInput(e: Event) {
  emit('update:modelValue', (e.target as HTMLTextAreaElement).value)
}
</script>

<template>
  <div class="relative min-h-48 flex-1 overflow-hidden rounded-lg border border-default bg-default/40">
    <div ref="backdrop" class="pointer-events-none absolute inset-0 overflow-auto p-2">
      <CodeBlock bare :code="highlightCode" language="javascript" />
    </div>
    <textarea
      ref="textarea"
      :value="modelValue"
      class="code-editor-input relative z-10 block h-full min-h-48 w-full resize-none border-0 bg-transparent p-2 font-mono text-[11px] leading-relaxed outline-none"
      spellcheck="false"
      autocapitalize="off"
      autocomplete="off"
      autocorrect="off"
      @focus="seedIfNeeded"
      @input="onInput"
      @scroll="syncScroll"
    />
  </div>
</template>

<style scoped>
.code-editor-input {
  color: transparent;
  caret-color: var(--ui-primary);
  tab-size: 2;
  white-space: pre;
  overflow-wrap: normal;
  overflow-x: auto;
}
.code-editor-input::selection {
  color: transparent;
  background: color-mix(in oklch, var(--ui-primary) 28%, transparent);
}
</style>
