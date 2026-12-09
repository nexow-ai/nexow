<script setup lang="ts">
import { WIDGET_FILE_OPENER, attachmentIconFor } from '~/files/opener'
// One turn of the transcript. A user turn is a "> prompt" line; an assistant turn is
// its timeline (thinking, todo, tool rows, task cards, prose) followed by the version
// chip, the meta row (duration · tokens · went well · report) and quick replies. The
// pending turn renders the LIVE timeline the generation store is filling in.
import { computed, inject, ref } from 'vue'
import type { WidgetChatMessage, WidgetVersion } from '~/widgets/db'
import type { TokenUsage } from '~/codegen/usage'
import type { WidgetTurnEvent } from '~/codegen/turnEvents'
import { displayAnswerTokens, formatDuration, formatTokens } from '~/codegen/usage'
import { compactWork, groupEvents, timelineFor, type TranscriptItem } from '~/widgets/chatTranscript'
import { useChatExpansion } from '~/composables/widgets/useWidgetChatExpansion'
import { useRelativeTime } from '~/composables/ui-chrome/useRelativeTime'
import { useWidgetDeployAttempts } from '~/composables/widgets/useWidgetDeployAttempts'
import { MANIFEST_PATH } from '~/widgets/files'

const props = defineProps<{
  message: WidgetChatMessage
  /** The live timeline while this (pending) turn streams. */
  live?: WidgetTurnEvent[] | null
  streamedCode?: string
  streamPath?: string
  /** Versions, to resolve a build turn's usage when the message carries none. */
  history: WidgetVersion[]
  multiAuthor?: boolean
  flash?: boolean
  busy?: boolean
  disabled?: boolean
  naming?: boolean
  /** The latest typed user turn — the only one that can be edited. */
  editable?: boolean
  liked?: boolean
  liking?: boolean
  /** When the live turn started (status + thinking durations). */
  startedAt?: number | null
  /** Present on the pending turn so its open reasoning row can host the status line. */
  widgetId?: string
  queued?: number
  /** Show what the last build put online under this turn (the newest built turn only). */
  outcomeWidgetId?: string
  username?: string | null
}>()

const emit = defineEmits<{
  send: [text: string]
  retry: []
  showVersion: [versionId: string | undefined]
  like: []
  report: []
  copy: [text: string]
  editLast: []
  rewind: [messageId: string]
  contextmenu: [e: MouseEvent, messageId: string]
  stop: []
}>()

const { t, locale } = useI18n({ useScope: 'global' })
const { relativeTime } = useRelativeTime(() => t('widget.chat.now'), { locale })

const m = computed(() => props.message)
// Summary cards start collapsed — the point of folding is not to read it back.
const summaryOpen = ref(false)
const timeline = computed(() => timelineFor(m.value, props.live))
const items = computed(() => compactWork(groupEvents(timeline.value)))
const expansion = useChatExpansion()
type DisplayItem = Exclude<TranscriptItem, { kind: 'work' }> | { kind: 'workHead'; id: string; events: WidgetTurnEvent[]; live: boolean }
/** The items as rendered: a folded stretch of work is its one header line, plus its rows
 *  only when opened — except the open reasoning row of a live turn, which hosts the status
 *  line and so always shows. */
const display = computed<DisplayItem[]>(() => {
  const out: DisplayItem[] = []
  const list = items.value
  list.forEach((item, i) => {
    if (item.kind !== 'work') { out.push(item); return }
    const live = !!m.value.pending && i === list.length - 1
    out.push({ kind: 'workHead', id: item.id, events: item.events, live })
    const open = expansion.isOpen(item.id, false)
    for (const ev of item.events) {
      if (open || ev.id === liveStatusThinkingId.value) out.push({ kind: 'event', event: ev })
    }
  })
  return out
})
const itemKey = (item: DisplayItem) => (item.kind === 'task' ? item.agent.id : item.kind === 'event' ? item.event.id : item.id)
const { attempts: deployAttempts } = useWidgetDeployAttempts()
/** A turn that wrote a manifest has a backend to deploy once it commits. */
const deployState = computed(() => {
  const wroteBackend = timeline.value.some((e) => (e.type === 'tool' && e.input?.path === MANIFEST_PATH) || (e.type === 'plan' && e.agents.some((a) => a.files.includes(MANIFEST_PATH))))
  if (!wroteBackend) return undefined
  const attempt = deployAttempts.value[props.outcomeWidgetId ?? props.widgetId ?? '']
  if (!attempt) return 'idle' as const
  return attempt.state === 'deploying' ? 'working' as const : attempt.state === 'refused' ? 'failed' as const : 'done' as const
})
/** The settled prose is the LAST text row; everything before it is the work. */
const lastTextId = computed(() => {
  for (let i = timeline.value.length - 1; i >= 0; i--) {
    const ev = timeline.value[i]!
    if (ev.type === 'text' && !ev.agent && !ev.ack) return ev.id
  }
  return null
})

function resolveUsage(msg: WidgetChatMessage): TokenUsage | null {
  if (msg.usage) return msg.usage
  if (msg.versionId) {
    const v = props.history.find((h) => h.id === msg.versionId)
    if (v?.usage) return v.usage
  }
  return null
}

/** "12.4s · 340 tokens" — wall-clock plus the tokens the model WROTE. */
const meta = computed(() => {
  if (m.value.role !== 'assistant' || m.value.pending || m.value.error) return ''
  const tokens = displayAnswerTokens(resolveUsage(m.value), m.value.content)
  const parts: string[] = []
  if (m.value.durationMs != null) parts.push(formatDuration(m.value.durationMs))
  if (tokens > 0) parts.push(t('widget.chat.tokensUsed', { count: formatTokens(tokens) }))
  return parts.join(' · ')
})

function shortId(versionId?: string): string {
  return versionId ? versionId.replace(/-/g, '').slice(0, 7) : ''
}
function shortTime(ts?: number): string {
  if (!ts) return ''
  return new Date(ts).toLocaleString(locale.value, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}
function absoluteTime(ts?: number): string {
  if (!ts) return ''
  return new Date(ts).toLocaleString(locale.value, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}
// A sent file that was saved into the widget opens from there (the turn's own copy of the
// bytes is gone by design).
const openWidgetFile = inject(WIDGET_FILE_OPENER, null)

// The retryable error card comes in several flavours; needCredits and aiUnavailable
// read alike and mean opposite things, so they never share wording.
const errorCard = computed(() => {
  const msg = m.value
  if (msg.role !== 'assistant' || !msg.error || msg.authRequired) return null
  if (!msg.retryable && !msg.truncated) return null
  let icon = 'i-lucide-wifi-off'
  let title = t('widget.chat.errorTitle')
  let body = msg.content || t('widget.chat.errorBody')
  // An interrupted turn whose build was stopped by the provider (see decorateThread) is that
  // provider card: the user did nothing wrong and nothing was charged.
  if (msg.interrupted && !msg.aiUnavailable) { icon = 'i-lucide-unplug'; title = t('widget.chat.interruptedTitle'); body = t('widget.chat.interruptedBody') }
  else if (msg.truncated) { icon = 'i-lucide-scissors'; title = t('widget.chat.truncatedTitle'); body = t('widget.chat.truncatedBody') }
  else if (msg.emptyReply) { icon = 'i-lucide-message-square-off'; title = t('widget.chat.emptyReplyTitle'); body = t('widget.chat.emptyReplyBody') }
  else if (msg.needCredits) { icon = 'i-lucide-coins'; title = t('widget.chat.needCreditsTitle'); body = t('widget.chat.needCreditsBody') }
  else if (msg.aiUnavailable) { icon = 'i-lucide-server-off'; title = t('widget.chat.aiUnavailableTitle'); body = t('widget.chat.aiUnavailableBody') }
  else if (msg.errorDetail) { icon = 'i-lucide-circle-alert'; title = t('widget.chat.failedTitle'); body = msg.errorDetail }
  if (msg.reason) body = msg.reason
  return { icon, title, body, retryable: !!msg.retryable }
})

/** The turn's time stands in for a block's own only when the block is the turn's sole
 *  reasoning (a legacy `thinking` field, or a turn recorded before blocks were timed). */
const thinkingElapsed = computed(() => {
  if (timeline.value.filter((ev) => ev.type === 'thinking' && !ev.agent).length !== 1) return null
  return props.startedAt && m.value.pending ? Date.now() - props.startedAt : m.value.durationMs
})
/** The reasoning row that stands in for the pinned status line: the latest open one. */
const liveStatusThinkingId = computed(() => {
  if (!m.value.pending || !props.widgetId) return null
  for (let i = timeline.value.length - 1; i >= 0; i--) {
    const ev = timeline.value[i]!
    if (ev.type === 'thinking' && !ev.done && !ev.agent) return ev.id
  }
  return null
})
</script>

<template>
  <!-- ── user turn ── -->
  <div
    v-if="message.summary"
    :data-message-id="message.id"
    class="wc-turn wc-turn--compacted chat-compacted"
    :class="{ 'message-flash': flash }"
  >
    <p class="wc-result wc-result--muted wc-compact-head">
      <UIcon name="i-lucide-fold-vertical" class="size-3 shrink-0" />
      {{ t('widget.chat.compacted', { count: message.summary.droppedMessages }) }}
      <span class="wc-dim tabular-nums">{{ formatTokens(message.summary.tokensBefore) }} → {{ formatTokens(message.summary.tokensAfter) }}</span>
    </p>
    <button type="button" class="user-msg-action" @click="summaryOpen = !summaryOpen">
      <UIcon :name="summaryOpen ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'" class="size-3" />
      {{ t('widget.chat.compactedShow') }}
    </button>
    <p v-if="summaryOpen" class="wc-result wc-result--body wc-result--muted">{{ message.content }}</p>
  </div>

  <div
    v-else-if="message.role === 'user'"
    :data-message-id="message.id"
    class="wc-turn wc-turn--user"
    :class="{ 'message-flash': flash, 'wc-turn--auto': message.auto }"
    @contextmenu.prevent.stop="emit('contextmenu', $event, message.id)"
  >
    <WidgetsChatAuthorBadge v-if="multiAuthor && message.author" :author="message.author" />
    <div class="wc-row wc-row--user chat-bubble chat-bubble--user rounded-br-sm">
      <span class="wc-prompt-glyph" aria-hidden="true">{{ message.auto ? '⚙' : '>' }}</span>
      <div class="wc-row-body min-w-0 flex-1">
        <p v-if="message.auto" class="wc-auto-label wc-dim">
          <UIcon name="i-lucide-wrench" class="size-3" />
          {{ t('widget.chat.autoFix') }}
        </p>
        <p v-else-if="message.via === 'copilot'" class="wc-auto-label wc-dim">
          <UIcon name="i-lucide-sparkles" class="size-3" />
          {{ t('widget.chat.viaCopilot') }}
        </p>
        <p class="wc-user-text">{{ message.content }}</p>
        <div v-if="message.attachments?.length" class="wc-chips">
          <UTooltip v-for="a in message.attachments" :key="a.id" :text="a.assetPath && openWidgetFile ? `${a.name} · ${t('files.chat.open')}` : a.name">
            <button
              v-if="a.assetPath && openWidgetFile"
              type="button"
              class="context-chip cursor-pointer hover:text-default"
              @click="openWidgetFile(a.assetPath)"
            >
              <UIcon :name="attachmentIconFor(a)" class="size-3 shrink-0 text-primary/70" />
              <span class="max-w-32 truncate">{{ a.name }}</span>
            </button>
            <span v-else class="context-chip">
              <UIcon :name="attachmentIconFor(a)" class="size-3 shrink-0 text-primary/70" />
              <span class="max-w-32 truncate">{{ a.name }}</span>
            </span>
          </UTooltip>
        </div>
      </div>
    </div>
    <div class="wc-row wc-row--meta wc-row--meta-user">
      <UTooltip v-if="message.at" :text="absoluteTime(message.at)">
        <span class="wc-meta-time wc-dim tabular-nums">
          <UIcon name="i-lucide-clock" class="size-3 shrink-0" />
          {{ relativeTime(message.at) }}
        </span>
      </UTooltip>
      <button type="button" class="user-msg-action" :aria-label="t('widget.chat.contextMenu.copy')" @click="emit('copy', message.content)">
        <UIcon name="i-lucide-copy" class="size-3" />
        <span class="user-msg-action-label">{{ t('widget.chat.contextMenu.copy') }}</span>
      </button>
      <button
        v-if="editable"
        type="button"
        class="user-msg-action"
        :disabled="busy || disabled"
        :aria-label="t('widget.chat.contextMenu.edit')"
        @click="emit('editLast')"
      >
        <UIcon name="i-lucide-pencil" class="size-3" />
        <span class="user-msg-action-label">{{ t('widget.chat.contextMenu.edit') }}</span>
      </button>
      <button
        v-if="!message.auto"
        type="button"
        class="user-msg-action"
        :disabled="busy || disabled"
        :aria-label="t('widget.chat.rewind.action')"
        data-testid="rewind-from-message"
        @click="emit('rewind', message.id)"
      >
        <UIcon name="i-lucide-undo-2" class="size-3" />
        <span class="user-msg-action-label">{{ t('widget.chat.rewind.action') }}</span>
      </button>
    </div>
  </div>

  <!-- ── assistant turn ── -->
  <div
    v-else
    :data-message-id="message.id"
    class="wc-turn wc-turn--assistant"
    :class="{ 'message-flash': flash, 'wc-turn--settled': !message.pending, 'wc-turn--pending': message.pending }"
    @contextmenu.prevent.stop="emit('contextmenu', $event, message.id)"
  >
    <WidgetsChatAuthorBadge v-if="multiAuthor && message.author" :author="message.author" />

    <!-- Auth gate: platform mode without a session -->
    <WidgetsAiGateBanner v-if="message.authRequired" class="w-full" @resolved="emit('retry')" />

    <template v-else>
      <template v-for="item in display" :key="itemKey(item)">
        <WidgetsChatWorkRow
          v-if="item.kind === 'workHead'"
          :id="item.id"
          :events="item.events"
          :live="item.live"
          :open="expansion.isOpen(item.id, false)"
          @toggle="expansion.toggle(item.id, false)"
        />
        <WidgetsChatAgentTeam
          v-else-if="item.kind === 'team'"
          :id="item.id"
          :tasks="item.tasks"
          :plan="item.plan"
          :timeline="timeline"
          :pending="!!message.pending"
          :deploy-state="deployState"
          :streamed-code="streamedCode"
          :stream-path="streamPath"
          :widget-id="widgetId"
        />
        <WidgetsChatTaskCard
          v-else-if="item.kind === 'task'"
          :agent="item.agent"
          :tools="item.tools"
          :rows="item.rows"
          :streamed-code="streamedCode"
          :stream-path="streamPath"
        />
        <WidgetsChatTextRow
          v-else-if="item.event.type === 'text'"
          :text="item.event.text"
          :active="!item.event.done && !!message.pending"
          :error="!!message.error && item.event.id === lastTextId"
        />
        <WidgetsChatThinkingRow
          v-else-if="item.event.type === 'thinking'"
          :event="item.event"
          :elapsed-ms="thinkingElapsed ?? undefined"
        >
          <template v-if="item.event.id === liveStatusThinkingId" #status>
            <WidgetsChatStatusLine :widget-id="widgetId!" :queued="queued" @stop="emit('stop')" />
          </template>
        </WidgetsChatThinkingRow>
        <WidgetsChatToolRow
          v-else-if="item.event.type === 'tool'"
          :event="item.event"
          :streamed-code="streamedCode"
          :stream-path="streamPath"
        />
        <WidgetsChatTodoList v-else-if="item.event.type === 'todo'" :items="item.event.items" />
        <div v-else-if="item.event.type === 'plot'" class="wc-row wc-row--plot" :data-event-id="item.event.id">
          <span class="wc-bullet wc-bullet--ok" aria-hidden="true">⏺</span>
          <WidgetsChatPlot :spec="item.event.spec" />
        </div>
        <WidgetsChatNoteRow v-else-if="item.event.type === 'interrupted'" kind="interrupted" />
        <WidgetsChatNoteRow
          v-else-if="item.event.type === 'slice'"
          kind="info"
          :text="item.event.reason === 'retry' ? t('widget.chat.cli.sliceRetried', { n: item.event.n }) : item.event.reason === 'resume' ? t('widget.chat.cli.sliceResumed', { n: item.event.n }) : t('widget.chat.cli.slice', { n: item.event.n })"
        />
        <WidgetsChatNoteRow v-else-if="item.event.type === 'error'" kind="error" :text="item.event.message" />
      </template>

      <!-- Friendly error card with a Retry affordance (transient failures), or the one
           non-retryable card: the change was too big to write. -->
      <div
        v-if="errorCard"
        class="wc-row wc-row--error-card border-error/40"
        :class="{ 'wc-row--retryable': errorCard.retryable }"
      >
        <p class="wc-error-title">
          <UIcon :name="errorCard.icon" class="size-3.5" />
          {{ errorCard.title }}
        </p>
        <p v-if="errorCard.body" class="wc-result wc-result--muted">{{ errorCard.body }}</p>
        <!-- The work above is saved with the build, and Retry continues it. -->
        <p v-if="errorCard.retryable && message.resumable" class="wc-result wc-result--muted wc-retry-keeps">
          <UIcon name="i-lucide-save" class="size-3 shrink-0" />
          {{ t('widget.chat.retryKeepsWork') }}
        </p>
        <UButton
          v-if="errorCard.retryable"
          size="xs"
          color="error"
          variant="soft"
          class="mt-1.5 gap-1"
          icon="i-lucide-rotate-cw"
          :disabled="busy || naming || disabled"
          :aria-label="t('widget.chat.retry')"
          @click="emit('retry')"
        >
          {{ t('widget.chat.retry') }}
        </UButton>
      </div>

      <!-- Lint findings on the version this turn produced. -->
      <ul v-if="message.issues?.length" class="wc-row wc-issues">
        <li v-for="(issue, i) in message.issues" :key="i" class="wc-issue">
          <UIcon name="i-lucide-alert-triangle" class="mt-0.5 size-3 shrink-0" />
          <span class="min-w-0">{{ issue }}</span>
        </li>
      </ul>

      <!-- Built a version: the row that RUNS it. -->
      <div v-if="message.builtVersion" class="wc-row wc-row--version">
        <UTooltip :text="t('widget.chat.viewVersion')">
          <button type="button" class="version-chip" @click="emit('showVersion', message.versionId)">
            <UIcon name="i-lucide-check-circle" class="size-3" />
            <span>{{ t('widget.chat.built') }}</span>
            <span v-if="message.versionId" class="version-chip-id">{{ shortId(message.versionId) }}</span>
            <span v-if="message.builtAt" class="version-chip-time">{{ shortTime(message.builtAt) }}</span>
          </button>
        </UTooltip>
      </div>

      <WidgetsChatBuildOutcome
        v-if="outcomeWidgetId"
        :widget-id="outcomeWidgetId"
        :version-id="message.versionId"
        :username="username"
        @send="emit('send', $event)"
      />

      <!-- Stopped mid-sentence, on purpose. -->
      <div v-if="message.stopped" class="wc-row wc-row--stopped">
        <p class="wc-result wc-result--muted">
          <UIcon name="i-lucide-square" class="size-2.5 shrink-0" />
          {{ t('widget.chat.stoppedNote') }}
        </p>
        <button type="button" class="stopped-retry" :disabled="busy || disabled" @click="emit('retry')">
          <UIcon name="i-lucide-rotate-cw" class="size-2.5" />
          {{ t('widget.chat.retry') }}
        </button>
      </div>

      <!-- What this reply cost, went-well, report — once settled. -->
      <div v-if="!message.pending" class="wc-row wc-row--meta">
        <p v-if="meta" class="wc-meta-time wc-dim tabular-nums">
          <UIcon name="i-lucide-timer" class="size-3 shrink-0" />
          {{ meta }}
        </p>
        <button
          v-if="message.builtVersion && message.versionId"
          type="button"
          class="like-build-btn"
          :class="{ 'is-liked': liked }"
          :disabled="liked || liking"
          @click="emit('like')"
        >
          <UIcon :name="liked ? 'i-lucide-check' : 'i-lucide-thumbs-up'" class="size-3" />
          {{ liked ? t('widget.chat.like.sentButton') : t('widget.chat.like.button') }}
        </button>
        <button type="button" class="report-build-btn" @click="emit('report')">
          <UIcon name="i-lucide-flag" class="size-3" />
          {{ t('widget.chat.report.button') }}
        </button>
      </div>

      <CommonChoiceOptions
        v-if="message.options?.length && !message.pending"
        :options="message.options"
        :selected="message.selectedOption"
        :label="message.selectedOption ? t('widget.chat.chose') : t('widget.chat.replyWith')"
        :disabled="busy || disabled"
        @select="(v: string) => emit('send', v)"
      />
    </template>
  </div>
</template>
