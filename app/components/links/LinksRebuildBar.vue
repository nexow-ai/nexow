<script setup lang="ts">
// The staging bar for the Links tab's Sources picker: shows what's about to be
// attached, an editable instruction, and the single "Rebuild widget" action that
// actually fires the AI turn. Deliberately NOT automatic on toggle (the user's own
// call, see the plan) — picking several connections/bots/agents in a row should cost
// one paid rebuild, not one per pick.
//
// Reuses the SAME entrypoint the Prompt tab uses (useWidgetChat().send) — there is
// no lower-level "just swap the data source" call. Connections ride the existing
// pin → buildChatTurn(pinned) pipeline automatically (useWidgetChatPrefs); bots and
// agents have no such pipeline yet, so their instruction text (attachmentSummary) is
// folded into the message itself. Attachment rows are only persisted after the
// rebuild actually lands a version, so a failed/aborted turn leaves nothing stale in
// the "My wiring" list.
import { computed, ref, watch } from 'vue'
import { attachmentSummary } from '~/codegen/widgetChatHelpers'
import { useWidgetAttachments } from '~/composables/links/useWidgetAttachments'
import { useWidgetChat } from '~/composables/widgets/useWidgetChat'
import { useWidgetChatPrefs } from '~/composables/widgets/useWidgetChatPrefs'
import type { AttachmentKind, StagedAttachment } from '~/widgets/db/attachmentDb'

const props = defineProps<{
  widgetId: string
  staged: StagedAttachment[]
  /** Pre-written instruction from a natural-language plan (see LinksNlComposer).
   *  Beats the generic default below, and is still editable before Rebuild. */
  instruction?: string
}>()
const emit = defineEmits<{ remove: [index: number], rebuilt: [] }>()

const { t } = useI18n({ useScope: 'global' })
const chatPrefs = useWidgetChatPrefs(() => props.widgetId)
const chat = useWidgetChat(() => props.widgetId)
const attachmentsStore = useWidgetAttachments()

function buildDefaultInstruction(items: StagedAttachment[]): string {
  const connections = items.filter((s) => s.kind === 'connection')
  const signals = items.filter((s): s is StagedAttachment & { kind: 'bot' | 'agent' | 'backend' } => s.kind !== 'connection')
  const parts: string[] = []
  if (connections.length) {
    parts.push(`Rebuild this widget to use ${connections.map((c) => c.label).join(', ')} for its data.`)
  }
  if (signals.length) parts.push(attachmentSummary(signals))
  return parts.join(' ')
}

const instruction = ref('')
const touched = ref(false)
watch(
  [() => props.staged, () => props.instruction],
  ([items, planned]) => {
    if (!touched.value) instruction.value = planned?.trim() || buildDefaultInstruction(items)
  },
  { immediate: true, deep: true }
)

function onInput() {
  touched.value = true
}

const canRebuild = computed(() => props.staged.length > 0 && instruction.value.trim().length > 0)
const busy = computed(() => chat.sending.value)
// The turn runs in the Prompt tab's thread, which isn't on screen from here — so a
// failure used to look like "the button span and nothing happened". The thread holds
// the real diagnosis (and the retry), so this points at it rather than restating the
// AI error taxonomy a second time.
const failed = computed(() => !busy.value && !!chat.error.value)

async function onRebuild() {
  if (!canRebuild.value || busy.value) return
  const items = props.staged
  for (const item of items) {
    if (item.kind === 'connection' && !chatPrefs.prefs.value.venueIds.includes(item.targetId)) {
      chatPrefs.toggleVenue(item.targetId)
    }
  }
  const result = await chat.send(instruction.value.trim())
  if (result?.builtVersion) {
    for (const item of items) {
      await attachmentsStore.create({
        widgetId: props.widgetId,
        kind: item.kind,
        targetId: item.targetId,
        label: item.label
      })
    }
    instruction.value = ''
    touched.value = false
    emit('rebuilt')
  }
}

const KIND_ICON: Record<AttachmentKind, string> = {
  connection: 'i-lucide-plug',
  bot: 'i-lucide-bot',
  agent: 'i-lucide-brain-circuit',
  backend: 'i-lucide-server'
}
</script>

<template>
  <div class="rebuild-bar flex shrink-0 flex-col gap-1.5 rounded-lg border border-primary/30 bg-primary/5 p-2">
    <div class="flex flex-wrap gap-1">
      <span
        v-for="(item, i) in staged"
        :key="`${item.kind}:${item.targetId}`"
        class="flex max-w-full items-center gap-1 rounded-full border border-default bg-default px-1.5 py-0.5 text-[10px] font-medium text-highlighted"
      >
        <UIcon :name="KIND_ICON[item.kind]" class="size-3 shrink-0 text-dimmed" />
        <span class="truncate">{{ item.label }}</span>
        <button type="button" class="shrink-0 text-dimmed hover:text-highlighted" :aria-label="t('links.removeAttachment')" @click="emit('remove', i)">
          <UIcon name="i-lucide-x" class="size-3" />
        </button>
      </span>
    </div>

    <UTextarea
      v-model="instruction"
      size="xs"
      :rows="2"
      autoresize
      :placeholder="t('links.rebuildInstructionPlaceholder')"
      @input="onInput"
    />

    <div class="flex items-center justify-between gap-2">
      <span class="min-w-0 flex-1 truncate text-[10px] text-dimmed">
        {{ busy ? t('links.rebuilding') : t('links.rebuildExplains', { count: staged.length }) }}
      </span>
      <UButton
        v-if="busy"
        size="xs"
        color="neutral"
        variant="subtle"
        icon="i-lucide-square"
        :label="t('links.stop')"
        @click="chat.stop()"
      />
      <UButton
        size="xs"
        color="primary"
        icon="i-lucide-hammer"
        :label="t('links.rebuildWidget')"
        :loading="busy"
        :disabled="!canRebuild || busy"
        @click="onRebuild"
      />
    </div>

    <p v-if="failed" class="text-[11px] leading-snug text-error" role="status">{{ t('links.rebuildFailed') }}</p>
  </div>
</template>
