<script setup lang="ts">
// A File widget's body: the host's file viewer drawn over the sandbox (ctx.embed.file).
//
// Keyed by PATH, and the pointer is read from the widget's live tree (Runtime's `files`),
// never from the embed request: the sandbox only gets to name a path, and when an edit is
// saved the new version's tree reaches here and the viewer swaps to the new bytes without
// the iframe being torn down (pointers are not in the frame key — see ~/widgets/assets).
import { computed, ref } from 'vue'
import type { WidgetFile } from '~/widgets/files'
import { findAsset, type AssetPointer } from '~/widgets/assets'
import { commitAssetChange } from '~/widgets/assetCommit'
import { ownsAsset } from '~/files/ownership'

const props = defineProps<{
  widgetId: string
  files: WidgetFile[]
  /** The file's display path (`assets/report.pdf`). */
  path: string
  /** Is this a writable host (the owner's own dashboard, not a preview or a public page)? */
  writable: boolean
}>()

const { t } = useI18n({ useScope: 'global' })
const asset = computed(() => findAsset(props.files, props.path))
const canEdit = computed(() => props.writable && !!asset.value && ownsAsset(asset.value.pointer))
const expanded = ref(false)

async function commit(next: AssetPointer): Promise<string | null> {
  const a = asset.value
  if (!a) return t('files.state.missing')
  const result = await commitAssetChange(props.widgetId, { put: [{ path: a.path, pointer: next }] })
  return result.error
}
</script>

<template>
  <div class="absolute inset-0 z-[1]">
    <FilesFileViewer
      v-if="asset"
      :pointer="asset.pointer"
      :path="asset.displayPath"
      :can-edit="canEdit"
      :commit="commit"
      compact
      @expand="expanded = true"
    />
    <div v-else class="flex h-full flex-col items-center justify-center gap-2 bg-default px-4 text-center">
      <UIcon name="i-lucide-file-x" class="size-6 text-muted" />
      <p class="text-xs text-muted">{{ t('files.state.missing') }}</p>
    </div>
    <LazyFilesFileViewerModal
      v-if="expanded && asset"
      :pointer="asset.pointer"
      :path="asset.displayPath"
      :can-edit="canEdit"
      :commit="commit"
      @close="expanded = false"
    />
  </div>
</template>
