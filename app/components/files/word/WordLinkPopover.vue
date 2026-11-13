<script setup lang="ts">
// The Word editor's link button: a small popover to add, change, open or remove a link
// (the editor's built-in link action asks with window.prompt, in English).
import { computed, ref, watch } from 'vue'
import type { Editor } from '@tiptap/vue-3'

const props = defineProps<{ editor: Editor }>()
const { t } = useI18n({ useScope: 'global' })

const open = ref(false)
const url = ref('')
const active = computed(() => props.editor.isActive('link'))
const disabled = computed(() => !props.editor.isEditable || (props.editor.state.selection.empty && !active.value))

watch(() => props.editor, (editor, _, onCleanup) => {
  const sync = () => { url.value = editor.getAttributes('link').href || '' }
  sync()
  editor.on('selectionUpdate', sync)
  onCleanup(() => editor.off('selectionUpdate', sync))
}, { immediate: true })

function normalized(raw: string): string {
  const v = raw.trim()
  if (!v) return ''
  return /^(https?:|mailto:|tel:)/i.test(v) ? v : `https://${v}`
}

function apply() {
  const href = normalized(url.value)
  if (!href) return
  props.editor.chain().focus().extendMarkRange('link').setLink({ href }).run()
  open.value = false
}

function remove() {
  props.editor.chain().focus().extendMarkRange('link').unsetLink().run()
  url.value = ''
  open.value = false
}

function visit() {
  const href = normalized(url.value)
  if (href) window.open(href, '_blank', 'noopener,noreferrer')
}
</script>

<template>
  <UPopover v-model:open="open" :ui="{ content: 'p-0.5' }">
    <UTooltip :text="t('files.word.toolbar.link')">
      <UButton
        icon="i-lucide-link"
        color="neutral"
        variant="ghost"
        active-color="primary"
        active-variant="soft"
        size="sm"
        :active="active"
        :disabled="disabled"
        :aria-label="t('files.word.toolbar.link')"
      />
    </UTooltip>
    <template #content>
      <UInput
        v-model="url"
        autofocus
        type="url"
        variant="none"
        class="w-72 max-w-[80vw]"
        :placeholder="t('files.word.toolbar.linkPlaceholder')"
        @keydown.enter.prevent="apply"
      >
        <div class="me-0.5 flex shrink-0 items-center gap-0.5">
          <UButton icon="i-lucide-corner-down-left" variant="ghost" size="sm" :disabled="!url" :aria-label="t('files.word.toolbar.linkApply')" @click="apply" />
          <UButton icon="i-lucide-external-link" color="neutral" variant="ghost" size="sm" :disabled="!url" :aria-label="t('files.word.toolbar.linkOpen')" @click="visit" />
          <UButton icon="i-lucide-unlink" color="neutral" variant="ghost" size="sm" :disabled="!active" :aria-label="t('files.word.toolbar.linkRemove')" @click="remove" />
        </div>
      </UInput>
    </template>
  </UPopover>
</template>
