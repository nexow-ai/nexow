<script setup lang="ts">
// A one-shot, invisible widget runtime used only to rasterize a thumbnail at
// share/publish time — mounted, captured via the existing useWidgetThumbnails
// pipeline, and torn down immediately after. Never on-screen, never left running:
// callers (the community composer, the marketplace share dialog) have no live
// widget instance to ask, so this stages one just long enough to ask it once.
//
// The same mount answers a second question the app used to never ask: does this
// widget actually WORK? Its logs are collected while it runs, and smokeVerdict
// reads them for the failures that reach other people — a module that throws on
// boot, an animation loop that re-arms twice a frame (the sandbox's rAF guard
// reports itself here), a widget that renders nothing at all. One mount, both
// answers; see ~/widgets/smokeTest.
import { useWidgetThumbnails } from '~/composables/widgets/useWidgetThumbnails'
import { smokeVerdict, type SmokeVerdict } from '~/widgets/smokeTest'
import type { WidgetLogEntry } from '~/widgets/db'

const thumbnails = useWidgetThumbnails()
const pending = ref<{ id: string; code: string } | null>(null)
let logs: WidgetLogEntry[] = []

function onLog(entry: WidgetLogEntry) {
  // Bounded: a widget logging in a loop must not grow this without limit while
  // the stage is up.
  if (logs.length < 200) logs.push(entry)
}

/** Mount `code` off-screen, wait for it to render, capture + downscale, tear down.
 *  Returns the data URL, or null if the widget never became capturable / the
 *  capture failed — a missing thumbnail is non-fatal for callers (placeholder card). */
async function captureCode(code: string): Promise<string | null> {
  return (await stage(code)).thumbnail
}

/** Same single mount, both answers: the thumbnail and what the run revealed. */
async function stage(code: string): Promise<{ thumbnail: string | null; verdict: SmokeVerdict }> {
  const id = `thumb-stage:${crypto.randomUUID()}`
  logs = []
  pending.value = { id, code }
  await nextTick()
  try {
    const thumbnail = await thumbnails.captureThumbnailFor(id, { settleMs: 900, maxWaitMs: 5000 })
    return { thumbnail, verdict: smokeVerdict(logs, !!thumbnail) }
  } finally {
    pending.value = null
    void thumbnails.removeThumbnail(id)
  }
}

/** Verdict only, for callers that already have a thumbnail. */
async function smokeTest(code: string): Promise<SmokeVerdict> {
  return (await stage(code)).verdict
}

defineExpose({ captureCode, stage, smokeTest })
</script>

<template>
  <div
    v-if="pending"
    aria-hidden="true"
    class="pointer-events-none fixed left-0 top-0 h-[360px] w-[480px] -translate-x-full opacity-0"
  >
    <WidgetsRuntime :code="pending.code" :widget-id="pending.id" @log="onLog" />
  </div>
</template>
