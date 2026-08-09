<script setup lang="ts">
// "Record this widget" — the camera control in a widget's header bar.
//
// Self-contained on purpose: DashboardWidgetBoxHeader is pure chrome that emits
// every action up to WidgetBox, but this one has its own popover, its own timer
// and its own three-way state, none of which the box needs to know about.
//
// The take is cropped to `[data-widget-body]`, so the header this button sits in
// is OUTSIDE the frame. That is what lets the recording indicator stay visible
// here at rest without landing in the video.
import { formatElapsed } from '~/capture/recorderLimits'
import { isRecordingWidget, regionCaptureSupported } from '~/composables/ui-chrome/useScreenRecorder'

const props = defineProps<{
  widgetId: string
  title: string
  /** Prompt/codegen view: there is no widget to record yet. */
  disabled?: boolean
}>()

const recorder = useScreenRecorder()
const { isSupported } = useNativeCapabilities()
const { t } = useI18n({ useScope: 'global' })

const open = ref(false)

/**
 * Region Capture is the whole feature, not a nicety: without it the picker's
 * chosen surface is the best we could record, which is not "this widget". Rather
 * than offer a button that would have to apologise, don't offer it.
 */
const available = computed(() => recorder.supported.value && regionCaptureSupported())
const canUseCamera = computed(() => isSupported('camera'))
const canUseMic = computed(() => isSupported('microphone'))

const recordingThis = computed(() => isRecordingWidget(props.widgetId))
/** Something else already owns the recorder — it is one machine per document. */
const busyElsewhere = computed(() => !recordingThis.value && (recorder.recording.value || recorder.busy.value))

const elapsed = computed(() => formatElapsed(recorder.elapsedMs.value))

function startRecording() {
  open.value = false
  void recorder.start({ target: { kind: 'widget', widgetId: props.widgetId, title: props.title } })
}

function stopRecording() {
  void recorder.stop()
}
</script>

<template>
  <template v-if="available">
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

    <UPopover v-else v-model:open="open">
      <UTooltip :text="busyElsewhere ? t('widget.recordBusy') : t('widget.recordWidget')">
        <UButton
          icon="i-lucide-video"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :disabled="disabled || busyElsewhere"
          :aria-label="t('widget.recordWidgetAria')"
          :class="open ? 'bg-elevated' : ''"
          @pointerdown.stop
        />
      </UTooltip>

      <template #content>
        <!-- Same shape as the toolbar's capture popover, and bound to the SAME
             persisted switches, so "include my camera" means one thing across
             the app rather than two. -->
        <div class="flex w-60 flex-col p-1" @pointerdown.stop>
          <button
            type="button"
            class="flex items-start gap-2 rounded-md px-2 py-1.5 text-left text-sm text-default transition-colors hover:bg-elevated"
            @click="startRecording"
          >
            <UIcon name="i-lucide-circle-dot" class="mt-0.5 size-4 shrink-0" />
            <span class="flex min-w-0 flex-1 flex-col">
              <span class="truncate">{{ t('widget.recordWidget') }}</span>
              <span class="text-xs text-dimmed">{{ t('widget.recordHint') }}</span>
            </span>
          </button>

          <div class="my-1 h-px bg-default" />
          <p class="px-2 pb-1 text-xs text-muted">{{ t('capture.options.includeLabel') }}</p>

          <USwitch
            v-model="recorder.cameraRequested.value"
            :disabled="!canUseCamera"
            :label="t('capture.options.camera')"
            :description="canUseCamera ? t('widget.cameraBubbleHint') : t('capture.options.noCamera')"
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
        </div>
      </template>
    </UPopover>
  </template>
</template>
