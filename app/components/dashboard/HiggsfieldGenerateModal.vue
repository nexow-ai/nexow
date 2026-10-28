<script setup lang="ts">
// "Generate with Higgsfield…": a prompt → an image or a short video on the user's
// own Higgsfield account (Connections → AI → Higgsfield). Submits, polls the
// asynchronous request, downloads the finished file and hands it to the host as a
// File — the canvas then uploads it exactly like a picked one, because Higgsfield
// deletes outputs a week after they finish.
//
// Closing stops the wait (the poll aborts with the modal); the request itself keeps
// running at Higgsfield, which the footer says, since it is still billed.
import {
  HIGGSFIELD_ASPECT_RATIOS,
  HIGGSFIELD_VIDEO_DURATIONS,
  downloadGeneration,
  submitGeneration,
  waitForGeneration,
  type HiggsfieldKind,
  type HiggsfieldStatus
} from '~/connections/higgsfieldGenerate'
import { useConnections } from '~/composables/connections/useConnections'

const open = defineModel<boolean>('open', { default: false })
const emit = defineEmits<{ generated: [kind: HiggsfieldKind, file: File] }>()

const { t } = useI18n({ useScope: 'global' })
const { ensureLoaded, runtimeConnFor } = useConnections()
const { openVenueConnector } = useVenueConnectorLink()

onMounted(ensureLoaded)

const conn = computed(() => runtimeConnFor('higgsfield'))

const kind = ref<HiggsfieldKind>('image')
const prompt = ref('')
const aspectRatio = ref<(typeof HIGGSFIELD_ASPECT_RATIOS)[number]>('1:1')
const duration = ref<(typeof HIGGSFIELD_VIDEO_DURATIONS)[number]>(5)

type Phase = 'idle' | 'submitting' | HiggsfieldStatus | 'saving'
const phase = ref<Phase>('idle')
const error = ref('')
let controller: AbortController | null = null

const busy = computed(() => phase.value !== 'idle')
const kindItems = computed(() => [
  { value: 'image', label: t('widget.board.generateImage'), icon: 'i-lucide-image' },
  { value: 'video', label: t('widget.board.generateVideo'), icon: 'i-lucide-video' }
])
const aspectItems = HIGGSFIELD_ASPECT_RATIOS.map((r) => ({ label: r, value: r }))
const durationItems = computed(() =>
  HIGGSFIELD_VIDEO_DURATIONS.map((n) => ({ label: t('widget.board.generateSeconds', { n }), value: n }))
)
const progressLabel = computed(() =>
  phase.value === 'saving' ? t('widget.board.generateSaving')
  : phase.value === 'in_progress' ? t('widget.board.generateInProgress')
  : t('widget.board.generateQueued')
)

function connect() {
  open.value = false
  openVenueConnector('higgsfield')
}

async function generate() {
  const c = conn.value
  const text = prompt.value.trim()
  if (!c || c.credentialsUnavailable || !text || busy.value) return
  error.value = ''
  controller = new AbortController()
  const { signal } = controller
  try {
    phase.value = 'submitting'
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
    const file = await downloadGeneration(c, requestId, kind.value, signal)
    emit('generated', kind.value, file)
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
      <!-- No credential yet: the connector is where it is added. -->
      <div v-if="!conn" class="flex flex-col items-start gap-2">
        <p class="text-xs text-muted">{{ t('widget.board.generateConnectHint') }}</p>
        <UButton :label="t('widget.board.generateConnect')" icon="i-lucide-plug" size="sm" @click="connect" />
      </div>

      <div v-else-if="conn.credentialsUnavailable" class="flex flex-col items-start gap-2">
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

        <label v-if="kind === 'image'" class="flex flex-col gap-1">
          <span class="text-xs font-medium text-muted">{{ t('widget.board.generateAspect') }}</span>
          <USelect v-model="aspectRatio" :items="aspectItems" size="sm" class="w-40" :disabled="busy" />
        </label>
        <label v-else class="flex flex-col gap-1">
          <span class="text-xs font-medium text-muted">{{ t('widget.board.generateDuration') }}</span>
          <USelect v-model="duration" :items="durationItems" size="sm" class="w-40" :disabled="busy" />
        </label>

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
          {{ busy ? t('widget.board.generateStopHint') : t('widget.board.generateModels') }}
        </p>
      </form>
    </template>
  </UiModal>
</template>
