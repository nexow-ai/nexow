<script setup lang="ts">
// A text file — Markdown, plain text or JSON. Markdown reads rendered (the same safe
// renderer as widget docs: raw HTML stays text), the rest as monospaced text; the owner
// edits the source in place.
import { computed, ref, watch } from 'vue'
import type { FileExport, FileFormatProps } from '~/files/editor'

const props = defineProps<FileFormatProps>()
const emit = defineEmits<{ dirty: [dirty: boolean]; error: [message: string] }>()
const { t } = useI18n({ useScope: 'global' })

const original = ref<string | null>(null)
const draft = ref('')
const isMarkdown = computed(() => props.pointer.ext === 'md')

props.loadBytes()
  .then((b) => { original.value = new TextDecoder().decode(b); draft.value = original.value })
  .catch(() => emit('error', t('files.text.loadFailed')))

// Leaving edit mode (Discard) puts the source back.
watch(() => props.editing, (on) => { if (!on) draft.value = original.value ?? '' })
watch(draft, (d) => emit('dirty', props.editing && original.value !== null && d !== original.value))

async function exportFile(): Promise<FileExport | null> {
  if (original.value === null || draft.value === original.value) return null
  if (props.pointer.ext === 'json') {
    try { JSON.parse(draft.value) } catch { throw new Error(t('files.text.invalidJson')) }
  }
  return { blob: new Blob([draft.value], { type: props.pointer.mime }) }
}

defineExpose({ exportFile })
</script>

<template>
  <textarea
    v-if="editing"
    v-model="draft"
    :aria-label="pointer.name"
    spellcheck="false"
    class="h-full w-full resize-none bg-default p-3 font-mono text-sm outline-none"
  />
  <div v-else class="h-full overflow-auto p-4">
    <CodeMarkdownBody v-if="isMarkdown" :source="original ?? ''" />
    <pre v-else class="whitespace-pre-wrap break-words font-mono text-sm">{{ original }}</pre>
  </div>
</template>
