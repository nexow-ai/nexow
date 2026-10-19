<script setup lang="ts">
// The question the record button asks: this camera, the current screen, or the
// whole Nexow window.
//
// The screen and the window are the existing recorder — same picker, same review.
// This component exists so that recorder is only set up once the question is on
// screen. Mounting it with the camera preview would pull the recorder's setup
// into every camera widget, including ones the user never records from.
//
// The camera bubble is left off for these takes. The widget is already showing
// the camera, and a second getUserMedia often fails because the device is busy
// — the recording would then be the screen with a hole where the bubble should
// have been. The persisted "camera bubble" preference is not touched.

import type { CameraRollSource } from '~/capture/cameraRoll'

const emit = defineEmits<{
  close: []
  camera: []
  screen: [source: Extract<CameraRollSource, 'canvas' | 'window'>]
}>()

const { t } = useI18n({ useScope: 'global' })
const recorder = useScreenRecorder()

const canScreen = computed(() => recorder.supported.value && recorder.state.value === 'idle')
const screenBlock = computed(() => {
  if (!recorder.supported.value) return t('widget.camera.screenUnsupported')
  if (recorder.state.value !== 'idle') return t('widget.camera.screenBusy')
  return ''
})

function pickScreen(scope: 'canvas' | 'tab') {
  if (!canScreen.value) return
  // The toolbar and this question share one scope. Choosing here is the choice.
  recorder.scope.value = scope
  emit('screen', scope === 'tab' ? 'window' : 'canvas')
  void recorder.start({ includeCamera: false })
}
</script>

<template>
  <div
    class="camera-ask"
    role="dialog"
    :aria-label="t('widget.camera.recordAsk')"
    @pointerdown.stop
  >
    <div class="mb-1.5 flex items-center justify-between gap-2 px-1">
      <p class="text-[11px] font-semibold text-white">{{ t('widget.camera.recordAsk') }}</p>
      <button
        type="button"
        class="camera-icon-btn"
        :aria-label="t('widget.camera.cancel')"
        @click="emit('close')"
      >
        <UIcon name="i-lucide-x" class="size-3.5" />
      </button>
    </div>
    <p v-if="screenBlock" class="px-1 pb-1 text-[10px] leading-4 text-amber-200/80">{{ screenBlock }}</p>

    <button type="button" class="camera-ask-option" @click="emit('camera')">
      <UIcon name="i-lucide-video" class="mt-0.5 size-4 shrink-0" />
      <span class="min-w-0 text-left">
        <span class="block text-xs font-semibold">{{ t('widget.camera.recordCamera') }}</span>
        <span class="block text-[10px] leading-4 text-white/60">{{ t('widget.camera.recordCameraHint') }}</span>
      </span>
    </button>

    <button
      type="button"
      class="camera-ask-option"
      :disabled="!canScreen"
      @click="pickScreen('canvas')"
    >
      <UIcon name="i-lucide-layout-dashboard" class="mt-0.5 size-4 shrink-0" />
      <span class="min-w-0 text-left">
        <span class="block text-xs font-semibold">{{ t('widget.camera.recordScreen') }}</span>
        <span class="block text-[10px] leading-4 text-white/60">{{ t('widget.camera.recordScreenHint') }}</span>
      </span>
    </button>

    <button
      type="button"
      class="camera-ask-option"
      :disabled="!canScreen"
      @click="pickScreen('tab')"
    >
      <UIcon name="i-lucide-app-window" class="mt-0.5 size-4 shrink-0" />
      <span class="min-w-0 text-left">
        <span class="block text-xs font-semibold">{{ t('widget.camera.recordWindow') }}</span>
        <span class="block text-[10px] leading-4 text-white/60">{{ t('widget.camera.recordWindowHint') }}</span>
      </span>
    </button>
  </div>
</template>

<style scoped>
.camera-ask {
  width: min(100%, 18.5rem);
  margin-bottom: 0.6rem;
  padding: 0.45rem;
  border: 1px solid rgb(255 255 255 / 0.14);
  border-radius: 0.85rem;
  background: rgb(0 0 0 / 0.72);
  color: white;
  box-shadow: 0 16px 40px -24px rgb(0 0 0 / 0.8);
  backdrop-filter: blur(16px) saturate(140%);
}

.camera-ask-option {
  display: flex;
  width: 100%;
  align-items: flex-start;
  gap: 0.5rem;
  border: 0;
  border-radius: 0.6rem;
  background: transparent;
  color: white;
  padding: 0.4rem 0.45rem;
  cursor: pointer;
  text-align: left;
}

.camera-ask-option:hover:not(:disabled) {
  background: rgb(255 255 255 / 0.08);
}

.camera-ask-option:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.camera-icon-btn {
  display: inline-flex;
  width: 1.4rem;
  height: 1.4rem;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 9999px;
  background: transparent;
  color: white;
  cursor: pointer;
}

.camera-icon-btn:hover {
  background: rgb(255 255 255 / 0.1);
}
</style>
