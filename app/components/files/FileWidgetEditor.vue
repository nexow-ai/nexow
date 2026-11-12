<script setup lang="ts">
// "Edit widget" on a File widget: its file, opened straight into the editor — not the AI
// builder, which would put a language model between the user and a document they can
// edit directly. Same routing as the website widget's EmbedEditor (View.vue), with the
// same escape hatch for anyone who wants to build something around the file instead.
import { computed } from 'vue'
import type { WidgetFile } from '~/widgets/files'
import { findAsset, type AssetPointer } from '~/widgets/assets'
import { commitAssetChange } from '~/widgets/assetCommit'
import { ownsAsset } from '~/files/ownership'

const props = defineProps<{ widgetId: string; files: WidgetFile[]; path: string }>()
const emit = defineEmits<{ close: []; saved: []; 'open-builder': [] }>()

const { t } = useI18n({ useScope: 'global' })
const asset = computed(() => findAsset(props.files, props.path))
const canEdit = computed(() => !!asset.value && ownsAsset(asset.value.pointer))

async function commit(next: AssetPointer): Promise<string | null> {
  const a = asset.value
  if (!a) return t('files.state.missing')
  return (await commitAssetChange(props.widgetId, { put: [{ path: a.path, pointer: next }] })).error
}
</script>

<template>
  <div class="flex h-full w-full min-h-0 flex-col bg-default">
    <div class="flex h-8 shrink-0 items-center gap-2 border-b border-default px-2">
      <span class="truncate text-xs font-medium text-muted">{{ t('files.widgetEditor.title') }}</span>
      <div class="ms-auto flex items-center gap-1">
        <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-sparkles" :label="t('files.widgetEditor.openBuilder')" @click="emit('open-builder')" />
        <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-x" :aria-label="t('files.toolbar.close')" @click="emit('close')" />
      </div>
    </div>
    <div class="relative min-h-0 flex-1">
      <FilesFileViewer
        v-if="asset"
        :pointer="asset.pointer"
        :path="asset.displayPath"
        :can-edit="canEdit"
        :start-editing="canEdit"
        :commit="commit"
        @saved="emit('saved')"
      />
      <div v-else class="flex h-full items-center justify-center text-xs text-muted">{{ t('files.state.missing') }}</div>
    </div>
  </div>
</template>
