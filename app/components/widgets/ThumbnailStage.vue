<script setup lang="ts">
// A one-shot, invisible widget runtime used only to rasterize a thumbnail at
// share/publish time — mounted, captured via the existing useWidgetThumbnails
// pipeline, and torn down immediately after. Never on-screen, never left running:
// callers (the community composer, the marketplace share dialog) have no live
// widget instance to ask, so this stages one just long enough to ask it once.
import { useWidgetThumbnails } from '~/composables/widgets/useWidgetThumbnails'

const thumbnails = useWidgetThumbnails()
const pending = ref<{ id: string; code: string } | null>(null)

/** Mount `code` off-screen, wait for it to render, capture + downscale, tear down.
 *  Returns the data URL, or null if the widget never became capturable / the
 *  capture failed — a missing thumbnail is non-fatal for callers (placeholder card). */
async function captureCode(code: string): Promise<string | null> {
  const id = `thumb-stage:${crypto.randomUUID()}`
  pending.value = { id, code }
  await nextTick()
  try {
    return await thumbnails.captureThumbnailFor(id, { settleMs: 900, maxWaitMs: 5000 })
  } finally {
    pending.value = null
    void thumbnails.removeThumbnail(id)
  }
}

defineExpose({ captureCode })
</script>

<template>
  <div
    v-if="pending"
    aria-hidden="true"
    class="pointer-events-none fixed left-0 top-0 h-[360px] w-[480px] -translate-x-full opacity-0"
  >
    <WidgetsRuntime :code="pending.code" :widget-id="pending.id" />
  </div>
</template>
