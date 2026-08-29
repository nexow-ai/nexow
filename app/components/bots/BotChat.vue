<script setup lang="ts">
// A bot's build conversation, with its commit history beside it.
//
// The layout is the widget chat's, because it answers the same two questions at once:
// the thread says WHY the bot is the way it is, and the rail says WHAT it has been.
// A turn that builds something carries a chip to the commit it produced, and the rail's
// nodes lead back to the message that produced them — so neither view is a dead end.
//
// The conversation is deliberately thinner than a widget's. A widget build is an agentic
// tool loop (reasoning, web search, a verifier round, streaming module source), and every
// one of those has a bubble. A bot turn is a single request that either yields a runnable
// spec or an honest refusal — see useBotChat for why that is a property of the Workers
// runtime, not a shortcut.
import type { WidgetVersion } from '~/widgets/db'
import { displayAnswerTokens, formatTokens, type TokenUsage } from '~/codegen/usage'
import type { BotDoc } from '~/bots/source'

const props = withDefaults(
  defineProps<{
    /** The saved bot, or null while the draft has never been committed. */
    botId: string | null
    /** The panel's working draft — the document a first turn starts from. */
    draftDoc?: BotDoc | null
    /** No key / no session: the thread stays readable, the composer does not run. */
    disabled?: boolean
  }>(),
  { draftDoc: null, disabled: false }
)

const emit = defineEmits<{
  /** A turn created the bot — the host binds its panel to the new row. */
  created: [id: string]
  /** A rail node was clicked and loaded; the host may want to re-read its form. */
  restored: [versionId: string]
}>()

const { t } = useI18n({ useScope: 'global' })

const chat = useBotChat(() => props.botId, {
  onCreated: (id) => emit('created', id),
  draftDoc: () => props.draftDoc
})
const versions = useBotVersions(() => props.botId)

const { messages, draft, busy } = chat

function answerTokenCount(m: { usage?: TokenUsage | null, content?: string }): number {
  return displayAnswerTokens(m.usage, m.content ?? '')
}

/** The rail reads `WidgetVersion`; `BotVersion` is that shape on purpose (see
 *  ~/bots/versions) so one timeline component draws both features' histories. */
const history = computed(() => versions.history.value as unknown as WidgetVersion[])

/** Which nodes lead back INTO this conversation rather than merely loading a version.
 *  A commit made from the code editor, or on another device, has no message here — the
 *  rail must not advertise a jump that would land nowhere. */
const jumpableIds = computed(() =>
  messages.value.filter((m) => m.versionId).map((m) => m.versionId as string)
)

const threadEl = ref<HTMLElement | null>(null)
const flashMessageId = ref<string | null>(null)

async function scrollToBottom(behavior: ScrollBehavior = 'auto') {
  await nextTick()
  const el = threadEl.value
  if (el) el.scrollTo({ top: el.scrollHeight, behavior })
}

watch(() => messages.value.length, () => { void scrollToBottom('smooth') })

watch(
  () => props.botId,
  () => {
    void chat.load()
    void versions.load()
    void scrollToBottom()
  },
  { immediate: true }
)

async function onSend(text: string) {
  if (props.disabled) return
  await chat.send(text)
}

/** A rail node whose turn is in this thread: walk back to the message instead of
 *  reloading a version the user is already running. */
function onJump(versionId: string) {
  const target = messages.value.find((m) => m.versionId === versionId)
  if (!target) return
  const el = threadEl.value?.querySelector<HTMLElement>(`[data-message-id="${target.id}"]`)
  el?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  flashMessageId.value = target.id
  setTimeout(() => { if (flashMessageId.value === target.id) flashMessageId.value = null }, 1200)
}

/** A rail node from outside this conversation: make that commit the running one. */
async function onSelect(versionId: string) {
  const ok = await versions.restore(versionId)
  if (ok) emit('restored', versionId)
}

/** The version chip on a turn. Restoring is the same action the rail performs — the chip
 *  is just the copy of it that sits where the user is reading. */
async function onShowVersion(versionId?: string | null) {
  if (!versionId) return
  if (versionId === versions.activeVersionId.value) return
  await onSelect(versionId)
}

const shortId = (id: string) => id.slice(0, 7)
const shortTime = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

const placeholders = computed(() => [
  t('bots.chat.ph1'),
  t('bots.chat.ph2'),
  t('bots.chat.ph3')
])
</script>

<template>
  <div class="flex h-full min-h-0 flex-col gap-2">
    <div class="flex min-h-0 flex-1 gap-1.5">
      <!-- Conversation + composer -->
      <div class="flex min-w-0 flex-1 flex-col gap-2">
        <div
          ref="threadEl"
          class="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1"
        >
          <div
            v-if="!messages.length"
            class="flex h-full flex-col items-center justify-center gap-1.5 px-4 text-center"
          >
            <UIcon name="i-lucide-sparkles" class="size-6 shrink-0 text-primary/70" />
            <p class="text-[13px] font-medium text-highlighted">{{ t('bots.chat.emptyTitle') }}</p>
            <p class="max-w-[16rem] text-[11px] leading-relaxed text-muted">{{ t('bots.chat.emptyBody') }}</p>
          </div>

          <template v-for="m in messages" :key="m.id">
            <!-- User bubble -->
            <div
              v-if="m.role === 'user'"
              :data-message-id="m.id"
              class="flex flex-col items-end gap-1"
              :class="{ 'bot-chat-flash': flashMessageId === m.id }"
            >
              <div
                class="max-w-full whitespace-pre-wrap break-words rounded-xl rounded-br-sm bg-primary/15 px-3 py-1.5 text-[12.5px] leading-relaxed text-highlighted ring-1 ring-primary/20"
              >
                {{ m.content }}
              </div>
            </div>

            <!-- Assistant bubble -->
            <div
              v-else
              :data-message-id="m.id"
              class="flex flex-col items-start gap-1.5"
              :class="{ 'bot-chat-flash': flashMessageId === m.id }"
            >
              <!-- Still working. One line: there is exactly one request in flight and no
                   sub-steps to narrate, so a multi-phase readout would be theatre. -->
              <div
                v-if="m.pending"
                class="flex w-full items-center gap-2 rounded-xl rounded-bl-sm border border-default bg-default/40 px-3 py-2 text-[11px] text-muted"
              >
                <UIcon name="i-lucide-loader-circle" class="size-3.5 shrink-0 animate-spin text-primary" />
                {{ t('bots.chat.thinking') }}
              </div>

              <div
                v-else
                class="rounded-xl rounded-bl-sm border px-3 py-1.5 text-[12.5px] leading-relaxed"
                :class="m.error
                  ? 'border-error/40 bg-error/10 text-error'
                  : 'border-default bg-default/50 text-highlighted'"
              >
                <p class="whitespace-pre-wrap break-words">{{ m.content }}</p>

                <!-- Built-a-version chip: which commit this turn produced. -->
                <UTooltip v-if="m.versionId" :text="t('bots.chat.viewVersion')">
                  <button
                    type="button"
                    class="bot-version-chip mt-1.5"
                    :class="{ 'is-active': m.versionId === versions.activeVersionId.value }"
                    @click="onShowVersion(m.versionId)"
                  >
                    <UIcon name="i-lucide-check-circle" class="size-3" />
                    <span>{{ t('bots.chat.committed') }}</span>
                    <span class="font-mono text-[10px] opacity-80">{{ shortId(m.versionId) }}</span>
                    <span class="text-[10px] opacity-60">{{ shortTime(m.createdAt) }}</span>
                  </button>
                </UTooltip>

                <UButton
                  v-if="m.error && m.retryable"
                  size="xs"
                  color="error"
                  variant="soft"
                  class="mt-2 gap-1"
                  icon="i-lucide-rotate-cw"
                  :disabled="busy || disabled"
                  :label="t('bots.chat.retry')"
                  @click="chat.retry()"
                />
              </div>

              <p
                v-if="answerTokenCount(m) > 0"
                class="inline-flex items-center gap-1 pl-1 text-[10px] tabular-nums text-dimmed"
              >
                <UIcon name="i-lucide-coins" class="size-3 shrink-0" />
                {{ formatTokens(answerTokenCount(m)) }}
              </p>
            </div>
          </template>
        </div>

        <!-- Composer -->
        <div class="shrink-0 rounded-xl border border-default bg-default/40 p-1.5 focus-within:border-primary/60">
          <CommonPlaceholdersAndVanishInput
            :model-value="draft"
            :placeholders="busy ? [] : placeholders"
            :disabled="disabled || busy"
            multiline
            @update:model-value="draft = $event"
            @vanish="(text: string) => onSend(text)"
          />
          <div class="mt-1 flex items-center justify-between gap-2">
            <div class="flex min-w-0 items-center gap-1">
              <AccountMessagesEmojiTrigger
                :stickers="false"
                side="top"
                align="start"
                @select="(value) => { draft += value }"
              />
              <p class="truncate text-[10px] text-dimmed">{{ t('bots.chat.hint') }}</p>
            </div>
            <UButton
              v-if="busy"
              size="xs"
              color="neutral"
              variant="ghost"
              icon="i-lucide-square"
              :label="t('bots.chat.stop')"
              @click="chat.stop()"
            />
            <UButton
              v-else
              size="xs"
              color="primary"
              variant="ghost"
              icon="i-lucide-send"
              :label="t('bots.chat.send')"
              :disabled="disabled || !draft.trim()"
              @click="onSend(draft)"
            />
          </div>
        </div>
      </div>

      <!-- The commit timeline: every version as a node, newest at the top, each stamped
           with when it landed and who committed it. -->
      <WidgetsVersionRail
        v-if="history.length"
        :history="history"
        :active-version-id="versions.activeVersionId.value"
        :jumpable-ids="jumpableIds"
        @select="onSelect"
        @jump="onJump"
      />
    </div>
  </div>
</template>

<style scoped>
.bot-version-chip {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  border-radius: 9999px;
  border: 1px solid var(--ui-border);
  padding: 0.125rem 0.5rem;
  font-size: 10.5px;
  color: var(--ui-text-muted);
  transition:
    color 0.15s ease,
    border-color 0.15s ease,
    background-color 0.15s ease;
}
.bot-version-chip:hover {
  color: var(--ui-text-highlighted);
  border-color: var(--ui-primary);
}
.bot-version-chip.is-active {
  border-color: color-mix(in oklab, var(--ui-primary) 50%, transparent);
  background: color-mix(in oklab, var(--ui-primary) 10%, transparent);
  color: var(--ui-text-highlighted);
}

/* Jumping from the rail lands on a message — the flash is what says "this one". */
.bot-chat-flash {
  animation: bot-chat-flash 1.2s ease;
}
@keyframes bot-chat-flash {
  0%,
  100% {
    background-color: transparent;
  }
  25% {
    background-color: color-mix(in oklab, var(--ui-primary) 12%, transparent);
  }
}
@media (prefers-reduced-motion: reduce) {
  .bot-chat-flash {
    animation: none;
  }
}
</style>
