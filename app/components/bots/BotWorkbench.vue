<script setup lang="ts">
// The bot workbench — the tabbed authoring surface a widget has had all along.
//
// A widget box flips between its running view and a panel of Builder / Code / Logs tabs
// (see WidgetsPromptPanel). A bot had one screen: a form. So the two features that are
// meant to be siblings — one rendering in a browser iframe, one executing in the cloud —
// were authored in completely different ways, and everything a widget author takes for
// granted (a conversation, the source, a history to roll back to) simply did not exist
// on the bot side.
//
// This is that surface:
//   Bot   — what the bot IS: the visual hub, its health, and the guided form. Provided by
//           the host as a slot, so the panel keeps owning the on-ramps (AI composer,
//           templates, cloud connections) it already had.
//   Chat  — the build conversation, with the commit rail beside it.
//   Code  — bot.json in a real editor, committing versions.
//   Runs  — what it actually did, most recent first.
//
// The Chat/Code/Runs tabs are gated on the bot EXISTING, with one exception: Chat is
// offered on a blank draft too, because the first turn is what creates the bot — the same
// way a widget's first prompt creates the widget. Code is not: there is nothing to edit
// until something has been committed, and an editor over a document that has never been
// saved would be a fourth place to author a bot that the other three do not know about.
import { parseBotDoc, serializeBotDoc, type BotDoc } from '~/bots/source'
import BotCodeTab from './BotCodeTab.vue'
import BotChat from './BotChat.vue'
import BotLogsViewer from './mission-control/BotLogsViewer.vue'

const props = withDefaults(
  defineProps<{
    /** The saved bot, or null for a draft that has never been committed. */
    botId: string | null
    /** The host's working draft, so a first chat turn has something to build on. */
    draftDoc?: BotDoc | null
    /** No key / no session: the AI surfaces stay readable but inert. */
    disabled?: boolean
  }>(),
  { draftDoc: null, disabled: false }
)

const emit = defineEmits<{
  /** A chat turn created the bot; the host binds its panel to the new row. */
  created: [id: string]
  /** The running configuration changed under the host (a commit or a restore), so its
   *  form should re-read the row rather than keep showing the draft it had. */
  changed: []
}>()

const { t } = useI18n({ useScope: 'global' })
const versions = useBotVersions(() => props.botId)
const runsStore = useBotRuns()

type Tab = 'bot' | 'chat' | 'code' | 'runs'
const tab = ref<Tab>('bot')

const hasBot = computed(() => !!props.botId)

const tabItems = computed(() => {
  const items = [
    { value: 'bot', label: t('bots.workbench.bot'), icon: 'i-lucide-bot' },
    { value: 'chat', label: t('bots.workbench.chat'), icon: 'i-lucide-sparkles' }
  ]
  if (hasBot.value) {
    items.push({ value: 'code', label: t('bots.workbench.code'), icon: 'i-lucide-code' })
    items.push({ value: 'runs', label: t('bots.workbench.runs'), icon: 'i-lucide-terminal' })
  }
  return items
})

// A bot can disappear under the selection (deleted, or the panel moved to a fresh draft).
// Fall back to the tab that always exists rather than leaving an empty body on screen.
watch(hasBot, (has) => {
  if (!has && (tab.value === 'code' || tab.value === 'runs')) tab.value = 'bot'
})

watch(
  () => props.botId,
  (id) => {
    if (!id) return
    void versions.load()
    void runsStore.load()
  },
  { immediate: true }
)

// --- code tab ------------------------------------------------------------------
const codeDraft = ref('')
const saving = ref(false)
const saveError = ref<string | null>(null)

const isModified = computed(() => versions.isModified(codeDraft.value))

/** Re-seed the editor from what is RUNNING, unless the user has unsaved edits — a commit
 *  landing from the chat (or another device) must not silently overwrite a draft someone
 *  is in the middle of typing. */
function syncDraft(force = false) {
  if (force || !codeDraft.value || !versions.isModified(codeDraft.value)) {
    codeDraft.value = versions.activeCode.value
  }
}

watch(() => versions.activeCode.value, () => syncDraft(), { immediate: true })
watch(tab, (next) => { if (next === 'code') syncDraft() })

async function onCommitCode() {
  if (saving.value) return
  saving.value = true
  saveError.value = null
  try {
    const res = await versions.commit({
      prompt: t('bots.code.handEdit'),
      code: codeDraft.value,
      origin: 'manual'
    })
    if (!res.applied) {
      saveError.value = versions.error.value
      return
    }
    // The edit is live even if the history write failed — say so rather than pretending
    // nothing happened, and keep the editor in the state that matches the bot.
    if (!res.version) saveError.value = versions.error.value
    // Adopt the CANONICAL text the commit stored, not the keystrokes that produced it —
    // otherwise a draft that differs only in whitespace stays marked as modified forever.
    syncDraft(true)
    emit('changed')
  } finally {
    saving.value = false
  }
}

function onCancelCode() {
  saveError.value = null
  syncDraft(true)
}

/**
 * Rewrite the draft as the canonical document.
 *
 * It round-trips through the SAME parse+serialize a commit does, so what the user sees
 * afterwards is byte-identical to what would be stored — a "format" that produced anything
 * else would leave the editor showing text the history never contained. It is also the
 * escape hatch from a draft that reads as modified only because its keys are in a
 * different order than the canonical form.
 */
function onFormatCode() {
  const result = parseBotDoc(codeDraft.value)
  if (result.ok) codeDraft.value = serializeBotDoc(result.doc)
}

// --- runs tab ------------------------------------------------------------------
const runs = computed(() =>
  props.botId ? runsStore.runs.value.filter((r) => r.bot_id === props.botId).slice(0, 25) : []
)
const openRunId = ref<string | null>(null)

function toggleRun(id: string) {
  openRunId.value = openRunId.value === id ? null : id
}

function runLogs(id: string) {
  const run = runs.value.find((r) => r.id === id)
  return Array.isArray(run?.logs) ? (run.logs as { level?: string; message: string; time?: number }[]) : []
}

const runTime = (iso: string) => new Date(iso).toLocaleString()
const runColor = (s: string) => (s === 'ok' ? 'success' : s === 'error' ? 'error' : 'neutral')

async function onChatCreated(id: string) {
  emit('created', id)
  await versions.load()
}

async function onRestored() {
  syncDraft(true)
  emit('changed')
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col gap-2">
    <UiSegmentedControl
      fill
      class="min-w-0 shrink-0"
      :model-value="tab"
      :items="tabItems"
      @update:model-value="(v: string | null) => { if (v) tab = v as Tab }"
    />

    <div class="min-h-0 flex-1 overflow-hidden">
      <!-- Bot: the host's own build surface (hub, form, on-ramps). -->
      <div v-show="tab === 'bot'" class="h-full min-h-0 overflow-y-auto">
        <slot name="bot" />
      </div>

      <!-- Chat: the conversation that authored this bot, and its commit rail. -->
      <div v-if="tab === 'chat'" class="h-full min-h-0">
        <BotChat
          :bot-id="botId"
          :draft-doc="draftDoc"
          :disabled="disabled"
          @created="onChatCreated"
          @restored="onRestored"
        />
      </div>

      <!-- Code: bot.json. -->
      <div v-else-if="tab === 'code'" class="flex h-full min-h-0">
        <BotCodeTab
          v-model="codeDraft"
          :active-code="versions.activeCode.value"
          :is-modified="isModified"
          :saving="saving"
          :save-error="saveError"
          @save="onCommitCode"
          @cancel="onCancelCode"
          @format="onFormatCode"
        />
      </div>

      <!-- Runs: what it actually did. -->
      <div v-else-if="tab === 'runs'" class="h-full min-h-0 overflow-y-auto">
        <p v-if="!runs.length" class="px-2 py-6 text-center text-[12px] text-muted">
          {{ t('bots.workbench.noRuns') }}
        </p>
        <div v-else class="flex flex-col gap-1.5">
          <div v-for="r in runs" :key="r.id" class="rounded-lg border border-default">
            <button
              type="button"
              class="flex w-full items-center gap-2 px-2 py-1.5 text-left"
              @click="toggleRun(r.id)"
            >
              <UBadge :color="runColor(r.status)" variant="subtle" size="sm">{{ r.status }}</UBadge>
              <span class="min-w-0 flex-1 truncate text-[11px] text-muted">{{ runTime(r.started_at) }}</span>
              <span v-if="r.duration_ms != null" class="shrink-0 text-[10px] tabular-nums text-dimmed">
                {{ r.duration_ms }}ms
              </span>
              <UIcon
                name="i-lucide-chevron-down"
                class="size-3.5 shrink-0 text-dimmed transition-transform"
                :class="openRunId === r.id ? 'rotate-180' : ''"
              />
            </button>
            <div v-if="openRunId === r.id" class="px-2 pb-2">
              <BotLogsViewer :logs="runLogs(r.id)" :error="r.error" class="max-h-56" />
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
