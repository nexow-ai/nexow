<script setup lang="ts">
// A widget file, full screen: the viewer/editor in a modal. Opened from a File widget's
// "Open full screen", a chat attachment, the Code tab, or a widget calling ctx.files.open.
import { computed } from 'vue'
import type { AssetPointer } from '~/widgets/assets'

const props = withDefaults(defineProps<{
  pointer: AssetPointer
  path: string
  canEdit?: boolean
  startEditing?: boolean
  commit?: (next: AssetPointer) => Promise<string | null>
}>(), { canEdit: false, startEditing: false, commit: undefined })

const emit = defineEmits<{ close: []; saved: [pointer: AssetPointer] }>()

const open = computed({
  get: () => true,
  set: (v: boolean) => {
    if (!v) emit('close')
  }
})
</script>

<template>
  <UiModal
    v-model:open="open"
    fullscreen
    :title="props.pointer.name"
    :ui="{ content: 'p-0', body: 'p-0 sm:p-0 h-full' }"
  >
    <template #content>
      <FilesFileViewer
        :pointer="props.pointer"
        :path="props.path"
        :can-edit="props.canEdit"
        :start-editing="props.startEditing"
        :commit="props.commit"
        closable
        @close="emit('close')"
        @saved="emit('saved', $event)"
      />
    </template>
  </UiModal>
</template>
