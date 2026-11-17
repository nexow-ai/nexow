<script setup lang="ts">
// The floating controls for a running recording.
//
// This exists as its own always-mounted surface rather than living in the toolbar
// because the toolbar is not guaranteed to be there: useToolbar lets the user hide
// any action and undock the whole tray. Someone who hides the capture button
// mid-recording would otherwise have no way to stop, short of the browser's own
// sharing bar.
//
// It sits OUTSIDE the dashboard canvas element on purpose. Where Region Capture is
// available the track is cropped to that element, so these controls are provably
// absent from the file. Where it isn't (Firefox, Safari) they are in frame, which
// is why the pill fades down once the pointer leaves it.
import { formatBytes, formatElapsed } from '~/capture/recorderLimits'
import { registerRecorderControl } from '~/capture/recorderControl'

const { t } = useI18n({ useScope: 'global' })
const recorder = useScreenRecorder()

// Let the Copilot (screen_recording) reach the recorder. This HUD is always mounted, which
// is why it — not the toolbar — is the one place that registers.
const unregisterControl = registerRecorderControl({
  supported: () => recorder.supported.value,
  state: () => recorder.state.value,
  elapsedMs: () => recorder.elapsedMs.value,
  bytes: () => recorder.bytes.value,
  take: () => {
    const r = recorder.result.value
    return r ? { durationMs: r.durationMs, bytes: r.bytes, name: r.file.name } : null
  },
  configure: (prefs) => {
    // The toolbar remembers these across sessions; a take the Copilot asked for must not
    // quietly rewrite them, so hand back a function that restores the user's own.
    const before = { scope: recorder.scope.value, mic: recorder.micRequested.value, tabAudio: recorder.tabAudioRequested.value, camera: recorder.cameraRequested.value }
    if (prefs.scope) recorder.scope.value = prefs.scope
    if (prefs.mic !== undefined) recorder.micRequested.value = prefs.mic
    if (prefs.tabAudio !== undefined) recorder.tabAudioRequested.value = prefs.tabAudio
    if (prefs.camera !== undefined) recorder.cameraRequested.value = prefs.camera
    return () => {
      recorder.scope.value = before.scope
      recorder.micRequested.value = before.mic
      recorder.tabAudioRequested.value = before.tabAudio
      recorder.cameraRequested.value = before.camera
    }
  },
  start: () => recorder.start(),
  stop: () => recorder.stop(),
  pause: () => recorder.pause(),
  resume: () => recorder.resume()
})
onBeforeUnmount(unregisterControl)

const hovered = ref(false)
const idle = ref(false)
let idleTimer: ReturnType<typeof setTimeout> | null = null

const open = computed(() => recorder.recording.value || recorder.state.value === 'finalizing')
const paused = computed(() => recorder.state.value === 'paused')

/** Only shows when the recording is in the frame — otherwise it's noise. */
const dimmable = computed(() => !recorder.cropped.value)

/**
 * A widget take names what it is recording, because the frame is a single box on
 * a screen full of them and the pill is the only place that says which.
 */
const widgetTitle = computed(() => {
  const target = recorder.target.value
  return target.kind === 'widget' ? target.title : ''
})

/**
 * Four states. "Blocked" is the one that matters: the browser remembers a
 * per-site refusal, so clicking again cannot work and the button has to say
 * where the fix actually lives instead of pretending to retry.
 */
const cameraTooltip = computed(() => {
  if (recorder.cameraLive.value) return t('capture.hud.hideCamera')
  if (recorder.cameraBlocked.value) return t('capture.hud.cameraBlocked')
  return recorder.cameraAvailable.value ? t('capture.hud.showCamera') : t('capture.hud.turnOnCamera')
})

function armIdle() {
  if (idleTimer) clearTimeout(idleTimer)
  idle.value = false
  if (!dimmable.value) return
  idleTimer = setTimeout(() => { idle.value = true }, 3000)
}

watch(open, (isOpen) => {
  if (isOpen) armIdle()
  else if (idleTimer) {
    clearTimeout(idleTimer)
    idleTimer = null
    idle.value = false
  }
})

watch(hovered, (isHovered) => {
  if (isHovered) {
    if (idleTimer) clearTimeout(idleTimer)
    idle.value = false
  } else {
    armIdle()
  }
})

onBeforeUnmount(() => {
  if (idleTimer) clearTimeout(idleTimer)
})
</script>

<template>
  <Teleport to="body">
    <Transition name="recorder-hud">
      <div
        v-if="open"
        class="fixed bottom-4 left-1/2 z-[2147481500] -translate-x-1/2"
        role="status"
        :aria-label="t('capture.hud.label')"
        @pointerenter="hovered = true"
        @pointerleave="hovered = false"
      >
        <div
          class="flex items-center gap-2 rounded-full border border-default bg-default/90 px-3 py-1.5 shadow-lg backdrop-blur transition-opacity duration-500"
          :class="idle ? 'opacity-25' : 'opacity-100'"
        >
          <span
            class="size-2.5 shrink-0 rounded-full"
            :class="paused ? 'bg-warning' : 'bg-error animate-pulse'"
            aria-hidden="true"
          />
          <span class="min-w-[3.25rem] font-mono text-sm tabular-nums text-highlighted">
            {{ formatElapsed(recorder.elapsedMs.value) }}
          </span>
          <span class="min-w-[4rem] text-xs tabular-nums text-muted">
            {{ formatBytes(recorder.bytes.value) }}
          </span>
          <span v-if="widgetTitle" class="max-w-[10rem] truncate text-xs text-muted">
            {{ widgetTitle }}
          </span>

          <span class="mx-0.5 h-4 w-px bg-default" aria-hidden="true" />

          <UTooltip :text="paused ? t('capture.hud.resume') : t('capture.hud.pause')">
            <UButton
              :icon="paused ? 'i-lucide-play' : 'i-lucide-pause'"
              color="neutral"
              variant="ghost"
              size="xs"
              square
              :aria-label="paused ? t('capture.hud.resume') : t('capture.hud.pause')"
              @click="paused ? recorder.resume() : recorder.pause()"
            />
          </UTooltip>

          <UTooltip v-if="recorder.micAvailable.value" :text="recorder.micEnabled.value ? t('capture.hud.muteMic') : t('capture.hud.unmuteMic')">
            <UButton
              :icon="recorder.micEnabled.value ? 'i-lucide-mic' : 'i-lucide-mic-off'"
              color="neutral"
              variant="ghost"
              size="xs"
              square
              :aria-label="recorder.micEnabled.value ? t('capture.hud.muteMic') : t('capture.hud.unmuteMic')"
              @click="recorder.toggleMic()"
            />
          </UTooltip>

          <UTooltip v-if="recorder.tabAudioAvailable.value" :text="recorder.tabAudioEnabled.value ? t('capture.hud.muteTab') : t('capture.hud.unmuteTab')">
            <UButton
              :icon="recorder.tabAudioEnabled.value ? 'i-lucide-volume-2' : 'i-lucide-volume-x'"
              color="neutral"
              variant="ghost"
              size="xs"
              square
              :aria-label="recorder.tabAudioEnabled.value ? t('capture.hud.muteTab') : t('capture.hud.unmuteTab')"
              @click="recorder.toggleTabAudio()"
            />
          </UTooltip>

          <!-- Always offered, even with no stream yet: `toggleCamera` opens the
               camera on demand, which is the only way back from a denied prompt,
               a camera another app had open, or the pre-flight switch being off.
               Refusing to show it was how a take ended up with no circle and no
               way to get one. -->
          <UTooltip :text="cameraTooltip">
            <UButton
              :icon="recorder.cameraLive.value ? 'i-lucide-video' : 'i-lucide-video-off'"
              :color="recorder.cameraBlocked.value ? 'warning' : 'neutral'"
              variant="ghost"
              size="xs"
              square
              :aria-label="cameraTooltip"
              @click="recorder.toggleCamera()"
            />
          </UTooltip>

          <UButton
            icon="i-lucide-square"
            color="error"
            variant="solid"
            size="xs"
            square
            :loading="recorder.state.value === 'finalizing'"
            :aria-label="t('capture.hud.stop')"
            @click="recorder.stop()"
          />
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.recorder-hud-enter-active,
.recorder-hud-leave-active {
  transition: opacity 0.2s ease, transform 0.2s ease;
}
.recorder-hud-enter-from,
.recorder-hud-leave-to {
  opacity: 0;
  transform: translate(-50%, 0.5rem);
}
</style>
