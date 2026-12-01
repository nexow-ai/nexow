<script setup lang="ts">
// "Generate…": a prompt → an image or a short video, on the model picked in the shared
// selector — a Nexow model (credits, /api/ai/media) or Higgsfield on the user's own
// account (Connections → AI → Higgsfield). Either way the host gets the result to
// place on the canvas: a stored URL (Nexow) or a File it uploads (Higgsfield, which
// deletes outputs a week after they finish).
//
// Closing stops the wait (the poll aborts with the modal); the request itself keeps
// running at the provider, which the footer says, since it is still billed.
import { generateMedia, MEDIA_VIDEO_DURATIONS } from '~/ai/media'
import {
  HIGGSFIELD_ASPECT_RATIOS,
  HIGGSFIELD_VIDEO_DURATIONS,
  downloadGeneration,
  submitGeneration,
  waitForGeneration,
  type HiggsfieldKind,
  type HiggsfieldStatus
} from '~/connections/higgsfieldGenerate'
import { useAiModel } from '~/composables/ai/useAiModel'
import { useConnections } from '~/composables/connections/useConnections'
import { recordUsage } from '~/composables/account/useUsage'
import { zeroUsage } from '~/codegen/usage'

const open = defineModel<boolean>('open', { default: false })
const emit = defineEmits<{ generated: [kind: HiggsfieldKind, media: File | string] }>()

const { t } = useI18n({ useScope: 'global' })
const { ensureLoaded, runtimeConnFor } = useConnections()
const { openVenueConnector } = useVenueConnectorLink()
const auth = useAuth()
const credits = useCredits()

onMounted(ensureLoaded)

const kind = ref<HiggsfieldKind>('image')
const imageModel = useAiModel('media-image', 'image')
const videoModel = useAiModel('media-video', 'video')
const selection = computed(() => (kind.value === 'image' ? imageModel : videoModel))
const onHiggsfield = computed(() => selection.value.source.value === 'higgsfield')
const conn = computed(() => (onHiggsfield.value ? runtimeConnFor('higgsfield') : null))

const prompt = ref('')
const aspectRatio = ref<(typeof HIGGSFIELD_ASPECT_RATIOS)[number]>('1:1')
const durations = computed<readonly number[]>(() => (onHiggsfield.value ? HIGGSFIELD_VIDEO_DURATIONS : MEDIA_VIDEO_DURATIONS))
const duration = ref<number>(6)
watch(durations, (list) => { if (!list.includes(duration.value)) duration.value = list[0]! })

type Phase = 'idle' | 'submitting' | HiggsfieldStatus | 'saving'
const phase = ref<Phase>('idle')
const progress = ref(0)
const error = ref('')
let controller: AbortController | null = null

const busy = computed(() => phase.value !== 'idle')
const kindItems = computed(() => [
  { value: 'image', label: t('widget.board.generateImage'), icon: 'i-lucide-image' },
  { value: 'video', label: t('widget.board.generateVideo'), icon: 'i-lucide-video' }
])
const aspectItems = HIGGSFIELD_ASPECT_RATIOS.map((r) => ({ label: r, value: r }))
const durationItems = computed(() => durations.value.map((n) => ({ label: t('widget.board.generateSeconds', { n }), value: n })))
const progressLabel = computed(() =>
  phase.value === 'saving' ? t('widget.board.generateSaving')
  : phase.value === 'in_progress' ? `${t('widget.board.generateInProgress')}${progress.value ? ` ${progress.value}%` : ''}`
  : t('widget.board.generateQueued')
)

function connect() {
  open.value = false
  openVenueConnector('higgsfield')
}

async function runNexow(text: string, signal: AbortSignal): Promise<string> {
  const req = {
    kind: kind.value,
    model: selection.value.model.value,
    prompt: text,
    aspectRatio: aspectRatio.value,
    ...(kind.value === 'video' ? { duration: duration.value } : {})
  }
  const media = await generateMedia(req, {
    signal,
    onProgress: (p) => { phase.value = 'in_progress'; progress.value = p }
  })
  void recordUsage({ kind: 'media', mode: 'platform', model: req.model, label: text, usage: zeroUsage(), credits: media.credits })
  credits.refresh()
  return media.url
}

async function runHiggsfield(text: string, signal: AbortSignal): Promise<File> {
  const c = conn.value
  if (!c || c.credentialsUnavailable) throw new Error(t('widget.board.generateKeyUnreadable'))
  const requestId = await submitGeneration(c, {
    kind: kind.value,
    prompt: text,
    ...(kind.value === 'image' ? { aspectRatio: aspectRatio.value } : { duration: duration.value })
  })
  phase.value = 'queued'
  await waitForGeneration(c, requestId, {
    signal,
    intervalMs: kind.value === 'video' ? 6000 : 3000,
    onStatus: (s) => { phase.value = s }
  })
  // Closing aborts the wait; also refuse to start/finish a download after that
  // so a completed fetch cannot emit `generated` into a closed modal.
  if (signal.aborted) throw new DOMException('Stopped waiting', 'AbortError')
  phase.value = 'saving'
  return downloadGeneration(c, requestId, kind.value, signal)
}

async function generate() {
  const text = prompt.value.trim()
  if (!text || busy.value) return
  error.value = ''
  progress.value = 0
  controller = new AbortController()
  const { signal } = controller
  try {
    phase.value = 'submitting'
    const media = onHiggsfield.value ? await runHiggsfield(text, signal) : await runNexow(text, signal)
    if (signal.aborted) return
    emit('generated', kind.value, media)
    open.value = false
  } catch (e) {
    if ((e as { name?: string })?.name === 'AbortError') return
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    phase.value = 'idle'
    controller = null
  }
}

// Closing (✕, Esc, the scrim) stops the wait — never leave a poll running for a
// modal nobody can see.
watch(open, (isOpen) => {
  if (!isOpen) controller?.abort()
})
onBeforeUnmount(() => controller?.abort())
</script>

<template>
  <UiModal
    v-model:open="open"
    :title="t('widget.board.generateTitle')"
    :description="t('widget.board.generateDescription')"
  >
    <template #body>
      <!-- Nexow models need an account (credits). -->
      <div v-if="!onHiggsfield && !auth.isAuthenticated.value" class="flex flex-col items-start gap-2">
        <p class="text-xs text-muted">{{ t('widget.board.generateSignIn') }}</p>
      </div>

      <div v-else-if="onHiggsfield && conn?.credentialsUnavailable" class="flex flex-col items-start gap-2">
        <p class="text-xs text-error">{{ t('widget.board.generateKeyUnreadable') }}</p>
        <UButton :label="t('widget.board.generateConnect')" icon="i-lucide-plug" size="sm" color="neutral" variant="soft" @click="connect" />
      </div>

      <form v-else class="flex flex-col gap-3" @submit.prevent="generate">
        <UiSegmentedControl
          :model-value="kind"
          :items="kindItems"
          @update:model-value="(v) => { if (!busy) kind = v as HiggsfieldKind }"
        />

        <label class="flex flex-col gap-1">
          <span class="text-xs font-medium text-muted">{{ t('common.ai.model') }}</span>
          <AiModelSelect
            v-if="kind === 'image'"
            v-model="imageModel.ref.value"
            category="image"
            size="sm"
            :disabled="busy"
            class="w-full"
          />
          <AiModelSelect v-else v-model="videoModel.ref.value" category="video" size="sm" :disabled="busy" class="w-full" />
        </label>

        <label class="flex flex-col gap-1">
          <span class="text-xs font-medium text-muted">{{ t('widget.board.generatePrompt') }}</span>
          <UTextarea
            v-model="prompt"
            :rows="3"
            autoresize
            :maxrows="8"
            :maxlength="2000"
            :disabled="busy"
            :placeholder="t('widget.board.generatePromptPlaceholder')"
            class="w-full"
          />
        </label>

        <div class="flex flex-wrap gap-3">
          <label v-if="kind === 'image' || !onHiggsfield" class="flex flex-col gap-1">
            <span class="text-xs font-medium text-muted">{{ t('widget.board.generateAspect') }}</span>
            <USelect v-model="aspectRatio" :items="aspectItems" size="sm" class="w-40" :disabled="busy" />
          </label>
          <label v-if="kind === 'video'" class="flex flex-col gap-1">
            <span class="text-xs font-medium text-muted">{{ t('widget.board.generateDuration') }}</span>
            <USelect v-model="duration" :items="durationItems" size="sm" class="w-40" :disabled="busy" />
          </label>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <UButton
            type="submit"
            :label="t('widget.board.generateRun')"
            icon="i-lucide-wand-sparkles"
            size="sm"
            :loading="busy"
            :disabled="!prompt.trim()"
          />
          <span v-if="busy" class="text-xs text-muted" role="status">{{ progressLabel }}</span>
        </div>

        <p v-if="error" class="flex items-start gap-1 text-xs text-error">
          <UIcon name="i-lucide-circle-x" class="mt-0.5 size-3.5 shrink-0" />
          <span>{{ t('widget.board.generateFailed') }}: {{ error }}</span>
        </p>
        <p class="text-[11px] text-dimmed">
          {{ busy ? t('widget.board.generateStopHint') : onHiggsfield ? t('widget.board.generateModels') : t('widget.board.generateCredits') }}
        </p>
      </form>
    </template>
  </UiModal>
</template>
