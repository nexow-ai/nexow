<script setup lang="ts">
// What you see the moment a recording stops: the take itself, then a decision.
//
// Two details here are not cosmetic.
//
// The duration shown is the one the RECORDER measured, never `video.duration`.
// MediaRecorder writes WebM headers before it knows how long the file will be, so
// the Duration element is absent and every reader reports `Infinity` — the number
// would read as "NaN:aN" and the scrubber would be dead. `nudgeDuration()` below
// forces the reader to resolve it by seeking past the end, which restores seeking
// for this preview. (The file itself keeps the defect for anyone who downloads it;
// MP4, which the codec ladder prefers wherever it exists, has no such problem.)
//
// Publish is gated on size rather than hidden: the Community composer uploads to a
// bucket with a hard ceiling, and a 10-minute take can exceed it. Save and Share
// go nowhere near that bucket, so they stay available.
import { canPublishSize, formatBytes, formatElapsed, PUBLISH_MAX_BYTES } from '~/capture/recorderLimits'
import { canNativeShareFiles, nativeShareFiles } from '~/utils/community/share'
import { notify } from '~/utils/notify'

const { t } = useI18n({ useScope: 'global' })
const recorder = useScreenRecorder()
const communityCompose = useCommunityCompose()

const videoEl = ref<HTMLVideoElement | null>(null)
const saving = ref(false)

const open = computed(() => recorder.state.value === 'reviewing' && !!recorder.result.value)
const shot = computed(() => recorder.result.value)
const publishable = computed(() => canPublishSize(shot.value?.bytes ?? 0))
const shareable = computed(() => !!shot.value && canNativeShareFiles([shot.value.file]))

/**
 * Force a WebM reader to work out the real duration. Seeking far past the end
 * makes it scan to the last cluster; once `durationchange` fires with a finite
 * value the scrubber works. No-op for MP4.
 */
function nudgeDuration() {
  const el = videoEl.value
  if (!el || !shot.value?.needsDurationFix) return
  const done = () => {
    if (el.duration === Infinity) return
    el.removeEventListener('durationchange', done)
    el.currentTime = 0
  }
  el.addEventListener('durationchange', done)
  try {
    el.currentTime = 1e101
  } catch {
    el.removeEventListener('durationchange', done)
  }
}

async function save() {
  if (saving.value) return
  saving.value = true
  try {
    const outcome = await recorder.save()
    // "Saved" and "Downloaded" are different claims, and a cancelled dialog is
    // neither — say which actually happened.
    if (outcome === 'saved' || outcome === 'downloaded') {
      notify({
        level: 'success',
        title: outcome === 'saved' ? t('capture.review.saved') : t('capture.review.downloaded'),
        source: 'capture'
      })
      recorder.dismiss()
    } else if (outcome === 'failed') {
      notify({ level: 'error', title: t('capture.errors.saveFailed'), source: 'capture' })
    }
  } finally {
    saving.value = false
  }
}

function publish() {
  const file = shot.value?.file
  if (!file || !publishable.value) return
  communityCompose.open()
  communityCompose.addFiles([file])
  recorder.dismiss()
}

async function share() {
  const file = shot.value?.file
  if (!file) return
  await nativeShareFiles([file], { title: t('capture.review.shareTitle') })
}

function onKeydown(e: KeyboardEvent) {
  if (open.value && e.key === 'Escape') recorder.dismiss()
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <Teleport to="body">
    <Transition name="recorder-review">
      <div
        v-if="open && shot"
        class="fixed inset-0 z-[2147482000] flex flex-col bg-default"
        role="dialog"
        aria-modal="true"
        :aria-label="t('capture.review.title')"
      >
        <header class="flex shrink-0 items-center justify-between gap-3 border-b border-default px-4 py-3">
          <div class="min-w-0">
            <p class="truncate text-sm font-semibold text-highlighted">{{ t('capture.review.title') }}</p>
            <p class="truncate text-xs text-muted">
              {{ formatElapsed(shot.durationMs) }} · {{ formatBytes(shot.bytes) }} · {{ shot.file.name }}
            </p>
          </div>
          <UButton
            color="neutral"
            variant="ghost"
            size="sm"
            :label="t('capture.review.discard')"
            @click="recorder.dismiss()"
          />
        </header>

        <div class="min-h-0 flex-1 overflow-hidden bg-muted p-4">
          <video
            ref="videoEl"
            :src="shot.objectUrl"
            controls
            playsinline
            class="mx-auto block max-h-full max-w-full rounded-lg bg-black object-contain"
            @loadedmetadata="nudgeDuration"
          />
        </div>

        <footer class="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-default px-4 py-3">
          <p v-if="recorder.wasHidden.value" class="text-xs text-warning">
            {{ t('capture.review.wasHidden') }}
          </p>
          <p v-else-if="!publishable" class="text-xs text-muted">
            {{ t('capture.review.tooLargeToPublish', { max: formatBytes(PUBLISH_MAX_BYTES) }) }}
          </p>
          <span v-else />

          <div class="flex flex-wrap items-center gap-2">
            <UButton
              v-if="shareable"
              color="neutral"
              variant="ghost"
              icon="i-lucide-share-2"
              :label="t('capture.review.share')"
              @click="share"
            />
            <UButton
              color="neutral"
              variant="subtle"
              icon="i-lucide-send"
              :label="t('capture.review.publish')"
              :disabled="!publishable"
              @click="publish"
            />
            <UButton
              color="primary"
              variant="solid"
              icon="i-lucide-download"
              :label="t('capture.review.save')"
              :loading="saving"
              @click="save"
            />
          </div>
        </footer>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.recorder-review-enter-active,
.recorder-review-leave-active {
  transition: opacity 0.18s ease;
}
.recorder-review-enter-from,
.recorder-review-leave-to {
  opacity: 0;
}
</style>
