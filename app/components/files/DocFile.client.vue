<script setup lang="ts">
// A legacy Word 97–2003 document (.doc), read-only: its text (~/files/docText). The layout
// can't be drawn in a browser; the words can.
import { ref } from 'vue'
import type { FileFormatProps } from '~/files/editor'
import { docText } from '~/files/docText'

const props = defineProps<FileFormatProps>()
const emit = defineEmits<{ dirty: [dirty: boolean]; error: [message: string] }>()
const { t } = useI18n({ useScope: 'global' })

const text = ref<string | null>(null)
props.loadBytes()
  .then(docText)
  .then((value) => { text.value = value })
  .catch(() => emit('error', t('files.doc.loadFailed')))

defineExpose({ exportFile: async () => null })
</script>

<template>
  <div class="flex h-full flex-col">
    <p class="shrink-0 border-b border-default px-3 py-1.5 text-xs text-dimmed">{{ t('files.doc.textOnly') }}</p>
    <pre class="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words p-4 font-sans text-sm">{{ text }}</pre>
  </div>
</template>
