<script setup lang="ts">
// "Report a problem" — reached from the small Report button under every settled
// assistant turn in CopilotChatTab.vue. The message is always required; the debug
// payload (preceding user prompt, reply text/reasoning, compact event timeline)
// is opt-in and assembled here from props the parent already resolved from the
// conversation — Copilot threads live in IndexedDB, so the server never sees them
// unless the user opts in.
import { notify } from '~/utils/notify'

const props = withDefaults(
  defineProps<{
    conversationId: string
    messageId?: string | null
    prompt?: string | null
    response?: string | null
    thinking?: string | null
    events?: string | null
  }>(),
  {
    messageId: null,
    prompt: null,
    response: null,
    thinking: null,
    events: null
  }
)

const open = defineModel<boolean>('open', { default: false })

const { t } = useI18n({ useScope: 'global' })

const MESSAGE_MAX = 4000

const message = ref('')
const includeDebug = ref(true)
const sending = ref(false)

const remaining = computed(() => MESSAGE_MAX - message.value.length)
const overLimit = computed(() => remaining.value < 0)
const canSend = computed(() => message.value.trim().length > 0 && !overLimit.value && !sending.value)
const hasDebugContent = computed(() =>
  !!(props.prompt || props.response || props.thinking || props.events)
)

// Fresh form every open — a stale message or a previous turn's debug would be
// filed against the wrong reply.
watch(open, (isOpen) => {
  if (!isOpen) return
  message.value = ''
  includeDebug.value = true
  sending.value = false
})

async function onSubmit() {
  if (!canSend.value) return
  sending.value = true
  try {
    await $fetch<unknown>('/api/copilot/report', {
      method: 'POST',
      body: {
        conversationId: props.conversationId,
        messageId: props.messageId,
        message: message.value.trim(),
        includeDebug: includeDebug.value,
        debug: includeDebug.value
          ? {
              prompt: props.prompt,
              response: props.response,
              thinking: props.thinking,
              events: props.events
            }
          : null
      }
    })
    notify({ level: 'success', title: t('copilot.report.sent') })
    open.value = false
  } catch (err) {
    notify({
      level: 'error',
      title: t('copilot.report.failed'),
      description: err instanceof Error ? err.message : String(err)
    })
  } finally {
    sending.value = false
  }
}
</script>

<template>
  <UiModal
    v-model:open="open"
    :title="t('copilot.report.modalTitle')"
    :description="t('copilot.report.modalDescription')"
  >
    <template #body>
      <div class="flex flex-col gap-3">
        <UFormField :label="t('copilot.report.fieldMessage')">
          <UTextarea
            v-model="message"
            :rows="5"
            :maxrows="10"
            autoresize
            class="w-full"
            :placeholder="t('copilot.report.fieldMessagePlaceholder')"
            :disabled="sending"
          />
          <template #help>
            <span :class="overLimit ? 'text-error' : 'text-dimmed'">{{ remaining }}</span>
          </template>
        </UFormField>

        <div class="flex items-center justify-between gap-3">
          <div class="min-w-0">
            <p class="text-sm text-default">{{ t('copilot.report.includeDebug') }}</p>
            <p class="text-xs text-dimmed">{{ t('copilot.report.includeDebugHint') }}</p>
          </div>
          <USwitch
            v-model="includeDebug"
            size="sm"
            :disabled="sending || !hasDebugContent"
            :aria-label="t('copilot.report.includeDebug')"
          />
        </div>
      </div>
    </template>
    <template #footer>
      <div class="flex w-full items-center justify-end gap-2">
        <UButton
          color="neutral"
          variant="ghost"
          size="sm"
          :label="t('copilot.report.cancel')"
          :disabled="sending"
          @click="open = false"
        />
        <UButton
          color="primary"
          size="sm"
          icon="i-lucide-flag"
          :label="t('copilot.report.submit')"
          :loading="sending"
          :disabled="!canSend"
          @click="onSubmit"
        />
      </div>
    </template>
  </UiModal>
</template>
