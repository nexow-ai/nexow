<script setup lang="ts">
// "Report this build" — reached from the small Report button under every
// settled assistant turn in PromptChat.vue. The message is always required;
// the debug payload (this turn's prompt, generated code, reply text/reasoning,
// and recent runtime logs) is opt-in and assembled here from props the parent
// already resolved from useWidgetChat's history, plus this device's own log
// buffer for the version (getVersionLogs — IndexedDB, never replicated).
import { notify } from '~/utils/notify'
import { getVersionLogs, type WidgetLogEntry } from '~/widgets/db'

const props = withDefaults(
  defineProps<{
    widgetId: string
    messageId?: string | null
    turnId?: string | null
    versionId?: string | null
    prompt?: string | null
    code?: string | null
    response?: string | null
    thinking?: string | null
  }>(),
  {
    messageId: null,
    turnId: null,
    versionId: null,
    prompt: null,
    code: null,
    response: null,
    thinking: null
  }
)

const open = defineModel<boolean>('open', { default: false })

const { t } = useI18n({ useScope: 'global' })

const MESSAGE_MAX = 4000

const message = ref('')
const includeDebug = ref(true)
const sending = ref(false)
const logs = ref<WidgetLogEntry[]>([])

const remaining = computed(() => MESSAGE_MAX - message.value.length)
const overLimit = computed(() => remaining.value < 0)
const canSend = computed(() => message.value.trim().length > 0 && !overLimit.value && !sending.value)
const hasDebugContent = computed(() =>
  !!(props.code || props.prompt || props.response || props.thinking || logs.value.length)
)

// Fresh form every open — a stale message or a previous turn's logs would be
// filed against the wrong build. Logs are read regardless of the toggle so the
// hint can say what's actually available; only sent when includeDebug is on.
watch(open, async (isOpen) => {
  if (!isOpen) return
  message.value = ''
  includeDebug.value = true
  sending.value = false
  logs.value = props.versionId ? await getVersionLogs(props.versionId, 200).catch(() => []) : []
})

async function onSubmit() {
  if (!canSend.value) return
  sending.value = true
  try {
    await $fetch<unknown>('/api/widgets/report', {
      method: 'POST',
      body: {
        widgetId: props.widgetId,
        messageId: props.messageId,
        turnId: props.turnId,
        versionId: props.versionId,
        message: message.value.trim(),
        includeDebug: includeDebug.value,
        debug: includeDebug.value
          ? {
              prompt: props.prompt,
              code: props.code,
              response: props.response,
              thinking: props.thinking,
              logs: logs.value.map((l) => ({ level: l.level, message: l.message, time: l.time }))
            }
          : null
      }
    })
    notify({ level: 'success', title: t('widget.chat.report.sent') })
    open.value = false
  } catch (err) {
    notify({
      level: 'error',
      title: t('widget.chat.report.failed'),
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
    :title="t('widget.chat.report.modalTitle')"
    :description="t('widget.chat.report.modalDescription')"
  >
    <template #body>
      <div class="flex flex-col gap-3">
        <UFormField :label="t('widget.chat.report.fieldMessage')">
          <UTextarea
            v-model="message"
            :rows="5"
            :maxrows="10"
            autoresize
            class="w-full"
            :placeholder="t('widget.chat.report.fieldMessagePlaceholder')"
            :disabled="sending"
          />
          <template #help>
            <span :class="overLimit ? 'text-error' : 'text-dimmed'">{{ remaining }}</span>
          </template>
        </UFormField>

        <div class="flex items-center justify-between gap-3">
          <div class="min-w-0">
            <p class="text-sm text-default">{{ t('widget.chat.report.includeDebug') }}</p>
            <p class="text-xs text-dimmed">{{ t('widget.chat.report.includeDebugHint') }}</p>
          </div>
          <USwitch
            v-model="includeDebug"
            size="sm"
            :disabled="sending || !hasDebugContent"
            :aria-label="t('widget.chat.report.includeDebug')"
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
          :label="t('widget.chat.report.cancel')"
          :disabled="sending"
          @click="open = false"
        />
        <UButton
          color="primary"
          size="sm"
          icon="i-lucide-flag"
          :label="t('widget.chat.report.submit')"
          :loading="sending"
          :disabled="!canSend"
          @click="onSubmit"
        />
      </div>
    </template>
  </UiModal>
</template>
