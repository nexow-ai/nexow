<script setup lang="ts">
// "Capture this widget" — the camera control in a widget's header. Same icon and
// same shape as the toolbar's capture tool, scoped to one widget: a still you can
// download or post, and a recording.
//
// SPLIT OF RESPONSIBILITIES
// Recording is owned here, because it has its own three-way state and a timer
// that nothing else needs to see. The two image actions are EMITTED instead:
// WidgetBox already owns `downloadImage` / `sendImageToPost` for its context
// menu, and those go through the sandbox-rasterize bridge with their own error
// handling. Re-implementing them here would be a second copy of a path that is
// easy to get subtly wrong.
//
// The take is cropped to `[data-widget-body]`, so the header this button sits in
// is OUTSIDE the frame. That is what lets the recording indicator stay visible
// here at rest without landing in the video.
import { formatElapsed } from '~/capture/recorderLimits'
import { isRecordingWidget, regionCaptureSupported } from '~/composables/ui-chrome/useScreenRecorder'

const props = withDefaults(defineProps<{
  widgetId: string
  title: string
  /** Prompt/codegen view: there is no rendered widget to capture yet. */
  disabled?: boolean
  /** Icon button in the header cluster, or a labeled row inside the overflow menu. */
  variant?: 'icon' | 'row'
}>(), {
  variant: 'icon'
})

const emit = defineEmits<{
  /** Download a PNG of this widget. */
  screenshot: []
  /** Copy a PNG of this widget to the clipboard. */
  copyImage: []
  /** Open the Community composer with a PNG of this widget attached. */
  shareImage: []
  /** Retake this widget's thumbnail (Community / Marketplace picture). */
  updateThumbnail: []
}>()

const recorder = useScreenRecorder()
const { isSupported } = useNativeCapabilities()
const { t } = useI18n({ useScope: 'global' })

// Mirrored to the parent: the header's hover cluster must stay shown while this is open.
const open = defineModel<boolean>('open', { default: false })

/**
 * Region Capture is what makes "record THIS widget" possible; without it the
 * picker's chosen surface is the best we could offer. The stills path has no
 * such dependency — it rasterizes inside the sandbox — so the button itself
 * stays, and only the recording rows drop out.
 */
const canRecord = computed(() => recorder.supported.value && regionCaptureSupported())
const canUseCamera = computed(() => isSupported('camera'))
const canUseMic = computed(() => isSupported('microphone'))

const recordingThis = computed(() => isRecordingWidget(props.widgetId))
/** Something else already owns the recorder — it is one machine per document. */
const busyElsewhere = computed(() => !recordingThis.value && (recorder.recording.value || recorder.busy.value))

const elapsed = computed(() => formatElapsed(recorder.elapsedMs.value))

// "Capture image" expands into its three actions instead of acting on click.
const imageOpen = ref(false)
watch(open, (v) => { if (!v) imageOpen.value = false })

function shoot() {
  open.value = false
  emit('screenshot')
}

function copyImage() {
  open.value = false
  emit('copyImage')
}

function shareImage() {
  open.value = false
  emit('shareImage')
}

function updateThumbnail() {
  open.value = false
  emit('updateThumbnail')
}

function startRecording() {
  open.value = false
  void recorder.start({ target: { kind: 'widget', widgetId: props.widgetId, title: props.title } })
}

function stopRecording() {
  void recorder.stop()
}
</script>

<template>
  <!-- Recording: a stop button that stays visible at rest, like the off-screen
       wire pill. It is a status mark, not hover chrome. -->
  <UTooltip v-if="recordingThis" :text="t('widget.stopRecording')">
    <button
      type="button"
      class="flex items-center gap-1 rounded-full border border-error/50 bg-default/90 px-1.5 py-0.5 text-[10px] font-medium text-error shadow-sm"
      :aria-label="t('widget.stopRecording')"
      @pointerdown.stop
      @click="stopRecording"
    >
      <UIcon name="i-lucide-square" class="size-3" />
      <span class="tabular-nums">{{ elapsed }}</span>
    </button>
  </UTooltip>

  <UPopover
    v-else
    v-model:open="open"
    :content="variant === 'row'
      ? { side: 'right', align: 'start', sideOffset: 6, collisionPadding: 8 }
      : undefined"
  >
    <button
      v-if="variant === 'row'"
      type="button"
      class="flex w-full items-center gap-2 rounded-md border px-2 py-1.5 text-left text-sm transition-colors"
      :class="open
        ? 'border-primary/50 bg-elevated text-highlighted'
        : 'border-transparent text-default hover:bg-elevated'"
      :disabled="disabled"
      :aria-label="t('widget.captureWidgetAria')"
      @pointerdown.stop
    >
      <UIcon name="i-lucide-camera" class="size-4 shrink-0" />
      <span class="min-w-0 flex-1 truncate">{{ t('widget.headerItems.capture') }}</span>
      <UIcon name="i-lucide-chevron-right" class="size-3.5 shrink-0 text-dimmed" />
    </button>
    <UTooltip v-else :text="t('widget.captureWidget')">
      <UButton
        icon="i-lucide-camera"
        color="neutral"
        variant="ghost"
        size="xs"
        square
        :disabled="disabled"
        :aria-label="t('widget.captureWidgetAria')"
        :class="open ? 'bg-elevated' : ''"
        @pointerdown.stop
      />
    </UTooltip>

    <template #content>
      <!-- Same shape as the toolbar's capture popover, and the recording switches
           are bound to the SAME persisted prefs, so "include my camera" means one
           thing across the app rather than two. -->
      <div class="flex w-64 flex-col p-1" @pointerdown.stop>
        <button
          type="button"
          class="flex items-start gap-2 rounded-md px-2 py-1.5 text-left text-sm text-default transition-colors hover:bg-elevated"
          :aria-expanded="imageOpen"
          @click="imageOpen = !imageOpen"
        >
          <UIcon name="i-lucide-image-down" class="mt-0.5 size-4 shrink-0" />
          <span class="flex min-w-0 flex-1 flex-col">
            <span class="truncate">{{ t('widget.captureImage') }}</span>
            <span class="text-xs text-dimmed">{{ t('widget.captureImageHint') }}</span>
          </span>
          <UIcon :name="imageOpen ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'" class="mt-0.5 size-3.5 shrink-0 text-dimmed" />
        </button>
        <div v-if="imageOpen" class="ml-4 flex flex-col border-l border-default pl-1">
          <button
            type="button"
            class="flex items-start gap-2 rounded-md px-2 py-1.5 text-left text-sm text-default transition-colors hover:bg-elevated"
            @click="copyImage"
          >
            <UIcon name="i-lucide-copy" class="mt-0.5 size-4 shrink-0" />
            <span class="flex min-w-0 flex-1 flex-col">
              <span class="truncate">{{ t('widget.copyImage') }}</span>
              <span class="text-xs text-dimmed">{{ t('widget.copyImageHint') }}</span>
            </span>
          </button>
          <button
            type="button"
            class="flex items-start gap-2 rounded-md px-2 py-1.5 text-left text-sm text-default transition-colors hover:bg-elevated"
            @click="shoot"
          >
            <UIcon name="i-lucide-download" class="mt-0.5 size-4 shrink-0" />
            <span class="flex min-w-0 flex-1 flex-col">
              <span class="truncate">{{ t('widget.downloadImage') }}</span>
              <span class="text-xs text-dimmed">{{ t('widget.downloadImageHint') }}</span>
            </span>
          </button>
          <button
            type="button"
            class="flex items-start gap-2 rounded-md px-2 py-1.5 text-left text-sm text-default transition-colors hover:bg-elevated"
            @click="updateThumbnail"
          >
            <UIcon name="i-lucide-refresh-cw" class="mt-0.5 size-4 shrink-0" />
            <span class="flex min-w-0 flex-1 flex-col">
              <span class="truncate">{{ t('widget.updateThumbnail') }}</span>
              <span class="text-xs text-dimmed">{{ t('widget.updateThumbnailHint') }}</span>
            </span>
          </button>
        </div>

        <button
          type="button"
          class="flex items-start gap-2 rounded-md px-2 py-1.5 text-left text-sm text-default transition-colors hover:bg-elevated"
          @click="shareImage"
        >
          <UIcon name="i-lucide-share-2" class="mt-0.5 size-4 shrink-0" />
          <span class="flex min-w-0 flex-1 flex-col">
            <span class="truncate">{{ t('widget.sendImageToPost') }}</span>
            <span class="text-xs text-dimmed">{{ t('widget.sendImageToPostHint') }}</span>
          </span>
        </button>

        <div class="my-1 h-px bg-default" />

        <button
          type="button"
          class="flex items-start gap-2 rounded-md px-2 py-1.5 text-left text-sm text-default transition-colors hover:bg-elevated disabled:opacity-40 disabled:hover:bg-transparent"
          :disabled="!canRecord || busyElsewhere"
          @click="startRecording"
        >
          <UIcon name="i-lucide-circle-dot" class="mt-0.5 size-4 shrink-0" />
          <span class="flex min-w-0 flex-1 flex-col">
            <span class="truncate">{{ t('widget.recordWidget') }}</span>
            <span class="text-xs text-dimmed">
              {{ busyElsewhere
                ? t('widget.recordBusy')
                : canRecord ? t('widget.recordHint') : t('capture.errors.widgetUnsupported') }}
            </span>
          </span>
        </button>

        <template v-if="canRecord">
          <div class="my-1 h-px bg-default" />
          <p class="px-2 pb-1 text-xs text-muted">{{ t('capture.options.includeLabel') }}</p>

          <USwitch
            v-model="recorder.cameraRequested.value"
            :disabled="!canUseCamera"
            :label="t('capture.options.camera')"
            :description="!canUseCamera ? t('capture.options.noCamera') : recorder.cameraBlocked.value ? t('capture.hud.cameraBlocked') : t('widget.cameraBubbleHint')"
            size="sm"
            class="px-2 py-1.5"
          />
          <USwitch
            v-model="recorder.micRequested.value"
            :disabled="!canUseMic"
            :label="t('capture.options.mic')"
            :description="canUseMic ? undefined : t('capture.options.noMic')"
            size="sm"
            class="px-2 py-1.5"
          />
          <USwitch
            v-model="recorder.tabAudioRequested.value"
            :label="t('capture.options.tabAudio')"
            size="sm"
            class="px-2 py-1.5"
          />
        </template>
      </div>
    </template>
  </UPopover>
</template>
