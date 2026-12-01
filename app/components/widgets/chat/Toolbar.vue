<script setup lang="ts">
// The composer's control row: the "+" menu (attachments + pinned connections), the
// model picker, the Web / Reasoning / Turbo toggles, the context meter and Compact, emoji, dictation,
// and Send ⇄ Stop. Always rendered — a running turn disables the controls rather
// than hiding them, so the row never reflows mid-build.
import { computed, nextTick, ref, watch } from 'vue'
import { CONTEXT_COMPACT_AUTO, CONTEXT_COMPACT_WARN } from '~/codegen/aiContext'
import { formatTokens } from '~/codegen/usage'
import { ATTACHMENT_ACCEPT, type AttachmentPicker } from '~/composables/widgets/useWidgetChatAttachments'
import { useAiModel } from '~/composables/ai/useAiModel'

const props = defineProps<{
  busy?: boolean
  disabled?: boolean
  canSend?: boolean
  webSearch: boolean
  reasoningOn: boolean
  turbo: boolean
  venueIds: string[]
  /** The meter shows once there is a thread. */
  showContext?: boolean
  contextTokens: number
  contextLimit: number
  contextRatio: number
  showCompact?: boolean
  compacting?: boolean
}>()

const emit = defineEmits<{
  toggle: [key: 'webSearch' | 'turbo']
  toggleReasoning: []
  compact: []
  files: [files: FileList]
  toggleVenue: [id: string]
  dictate: [text: string]
  send: []
  stop: []
}>()

const { t } = useI18n({ useScope: 'global' })
// The builder's model (starts at the account default, switchable per session).
const { ref: builderModel } = useAiModel('builder')

const toggleButtons = computed(() => [
  { key: 'webSearch' as const, icon: 'i-lucide-globe', on: props.webSearch, label: t('widget.chat.toggles.web'), hint: t('widget.chat.toggles.webHint'), onClick: () => emit('toggle', 'webSearch') },
  { key: 'reasoning' as const, icon: 'i-lucide-brain', on: props.reasoningOn, label: t('widget.chat.toggles.reasoning'), hint: t('widget.chat.toggles.reasoningHint'), onClick: () => emit('toggleReasoning') },
  { key: 'turbo' as const, icon: 'i-lucide-zap', on: props.turbo, label: t('widget.chat.toggles.turbo'), hint: t('widget.chat.toggles.turboHint'), onClick: () => emit('toggle', 'turbo') }
])

// ── the "+" menu ──
const plusOpen = ref(false)
const plusView = ref<'menu' | 'connections'>('menu')
const connectionsQuery = ref('')
watch(plusOpen, (open) => { if (!open) { plusView.value = 'menu'; connectionsQuery.value = '' } })

const attachItems = computed(() => [
  { kind: 'image' as const, icon: 'i-lucide-image', label: t('widget.chat.attach.image') },
  { kind: 'pdf' as const, icon: 'i-lucide-file-text', label: t('widget.chat.attach.pdf') },
  { kind: 'text' as const, icon: 'i-lucide-file-code-2', label: t('widget.chat.attach.text') },
  { kind: 'sheet' as const, icon: 'i-lucide-file-spreadsheet', label: t('widget.chat.attach.sheet') },
  { kind: 'word' as const, icon: 'i-lucide-file-type', label: t('widget.chat.attach.word') },
  { kind: 'video' as const, icon: 'i-lucide-film', label: t('widget.chat.attach.video') }
])

const fileInput = ref<HTMLInputElement | null>(null)
const fileAccept = ref<string>(ATTACHMENT_ACCEPT.image)
const fileCapture = ref<'environment' | undefined>(undefined)
const { handheld: canCapturePhoto } = useCamera()

async function pickFiles(kind: AttachmentPicker) {
  fileAccept.value = ATTACHMENT_ACCEPT[kind]
  fileCapture.value = undefined
  plusOpen.value = false
  await nextTick()
  fileInput.value?.click()
}
async function capturePhoto() {
  fileAccept.value = ATTACHMENT_ACCEPT.image
  fileCapture.value = 'environment'
  plusOpen.value = false
  await nextTick()
  fileInput.value?.click()
}
function onFilesPicked(e: Event) {
  const input = e.target as HTMLInputElement
  if (input.files?.length) emit('files', input.files)
  input.value = ''
}

/** /attach and /connect reach the menu from the keyboard. */
function openAttach() {
  plusView.value = 'menu'
  plusOpen.value = true
}
function openConnections(query?: string) {
  connectionsQuery.value = query ?? ''
  plusView.value = 'connections'
  plusOpen.value = true
}
defineExpose({ openAttach, openConnections })

// ── wallpaper picker ──
const bgOpen = ref(false)

// ── context meter ──
const CONTEXT_RING_R = 8
const CONTEXT_RING_C = 2 * Math.PI * CONTEXT_RING_R
const contextRingDash = computed(() => {
  const filled = CONTEXT_RING_C * props.contextRatio
  return `${filled} ${CONTEXT_RING_C - filled}`
})
const contextRingTone = computed(() =>
  props.contextRatio >= CONTEXT_COMPACT_AUTO ? 'is-critical' : props.contextRatio >= CONTEXT_COMPACT_WARN ? 'is-warning' : ''
)
const contextPct = computed(() => Math.round(props.contextRatio * 100))
const contextTip = computed(() =>
  t('widget.chat.contextTip', { used: formatTokens(props.contextTokens), limit: formatTokens(props.contextLimit), pct: contextPct.value })
)
const compactTip = computed(() => `${t('widget.chat.toggles.compact')} — ${t('widget.chat.toggles.compactHint')}`)
</script>

<template>
  <div class="wc-toolbar composer-toolbar flex items-center justify-between gap-2">
    <div class="composer-toggles flex flex-wrap items-center gap-1">
      <UPopover v-model:open="plusOpen" :content="{ side: 'top', align: 'start', sideOffset: 6 }" :ui="{ content: 'w-72 p-1.5' }">
        <UTooltip :text="t('widget.chat.attach.add')">
          <button
            type="button"
            class="composer-plus"
            :class="{ 'composer-toggle-on': plusOpen }"
            :disabled="disabled || busy"
            :aria-label="t('widget.chat.attach.add')"
          >
            <UIcon name="i-lucide-plus" class="size-3.5" />
          </button>
        </UTooltip>
        <template #content>
          <div v-if="plusView === 'menu'" class="flex flex-col">
            <button v-for="item in attachItems" :key="item.kind" type="button" class="plus-row" @click="pickFiles(item.kind)">
              <UIcon :name="item.icon" class="size-3.5 shrink-0 text-muted" />
              <span class="flex-1 text-left">{{ item.label }}</span>
            </button>
            <button v-if="canCapturePhoto" type="button" class="plus-row" @click="capturePhoto">
              <UIcon name="i-lucide-camera" class="size-3.5 shrink-0 text-muted" />
              <span class="flex-1 text-left">{{ t('widget.chat.attach.camera') }}</span>
            </button>
            <span class="plus-sep" aria-hidden="true" />
            <button type="button" class="plus-row" @click="plusView = 'connections'">
              <UIcon name="i-lucide-plug" class="size-3.5 shrink-0 text-muted" />
              <span class="flex-1 text-left">{{ t('widget.chat.connections.title') }}</span>
              <span v-if="venueIds.length" class="plus-count">{{ venueIds.length }}</span>
              <UIcon name="i-lucide-chevron-right" class="size-3.5 shrink-0 text-dimmed" />
            </button>
          </div>
          <div v-else class="flex flex-col gap-1">
            <button type="button" class="plus-back" @click="plusView = 'menu'">
              <UIcon name="i-lucide-chevron-left" class="size-3.5" />
              {{ t('widget.chat.connections.title') }}
            </button>
            <WidgetsChatConnectionsPicker
              :selected="venueIds"
              :initial-query="connectionsQuery"
              @toggle="(id) => emit('toggleVenue', id)"
              @connect="plusOpen = false"
            />
          </div>
        </template>
      </UPopover>

      <AiModelSelect v-model="builderModel" variant="ghost" :disabled="busy" class="max-w-44" />

      <UTooltip v-for="b in toggleButtons" :key="b.key" :text="`${b.label} — ${b.hint}`">
        <button
          type="button"
          class="composer-toggle"
          :class="{ 'composer-toggle-on': b.on }"
          :aria-pressed="b.on"
          :aria-label="b.label"
          :disabled="busy"
          @click="b.onClick()"
        >
          <UIcon :name="b.icon" class="size-3.5" />
          <span class="composer-toggle-label">{{ b.label }}</span>
        </button>
      </UTooltip>

      <UTooltip v-if="showContext" :text="contextTip">
        <span class="context-badge" :class="contextRingTone" :aria-label="contextTip">
          <svg class="context-badge-ring" viewBox="0 0 20 20" aria-hidden="true">
            <circle class="context-badge-track" cx="10" cy="10" :r="CONTEXT_RING_R" fill="none" stroke-width="2" />
            <circle class="context-badge-fill" cx="10" cy="10" :r="CONTEXT_RING_R" fill="none" stroke-width="2" stroke-linecap="round" :stroke-dasharray="contextRingDash" transform="rotate(-90 10 10)" />
          </svg>
          <span class="context-badge-level tabular-nums">{{ contextPct }}</span>
        </span>
      </UTooltip>

      <UTooltip v-if="showCompact" :text="compactTip">
        <button type="button" class="context-compact" :disabled="busy" :aria-label="t('widget.chat.toggles.compact')" @click="emit('compact')">
          <UIcon :name="compacting ? 'i-lucide-loader-2' : 'i-lucide-fold-vertical'" class="size-3" :class="{ 'animate-spin': compacting }" />
        </button>
      </UTooltip>

      <UPopover v-model:open="bgOpen" :content="{ side: 'top', align: 'start', sideOffset: 6 }" :ui="{ content: 'w-80 p-2' }">
        <UTooltip :text="t('widget.chat.cli.backgrounds.title')">
          <button type="button" class="wc-bg-btn composer-plus" :class="{ 'composer-toggle-on': bgOpen }" :aria-label="t('widget.chat.cli.backgrounds.title')">
            <UIcon name="i-lucide-image" class="size-3.5" />
          </button>
        </UTooltip>
        <template #content>
          <WidgetsChatBackgrounds />
        </template>
      </UPopover>
      <AccountMessagesEmojiTrigger :stickers="false" side="top" align="start" @select="(value: string) => emit('dictate', value)" />
      <span class="composer-voice inline-flex">
        <NativeVoiceButton :disabled="disabled || busy" @text="(v: string) => emit('dictate', v)" />
      </span>
    </div>

    <UButton
      v-if="!busy"
      size="xs"
      color="primary"
      class="ml-auto shrink-0 gap-1"
      :disabled="!canSend || disabled"
      :aria-label="t('widget.chat.send')"
      @click="emit('send')"
    >
      <UIcon name="i-lucide-arrow-up" class="size-3.5" />
      <span class="send-kbd flex items-center gap-0.5">
        <UKbd value="enter" size="sm" />
      </span>
    </UButton>
    <UButton
      v-else
      size="xs"
      color="neutral"
      variant="subtle"
      icon="i-lucide-square"
      class="ml-auto shrink-0"
      :aria-label="t('widget.stop')"
      @click="emit('stop')"
    />

    <input ref="fileInput" type="file" multiple class="hidden" :accept="fileAccept" :capture="fileCapture" @change="onFilesPicked">
  </div>
</template>
