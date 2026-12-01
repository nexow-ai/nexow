<script setup lang="ts">
// One node in an assistant turn's timeline: a connector rail + a node dot (icon per
// kind) and the step's content. Dispatches by event type — reasoning, answer text,
// a tool/connection step (CopilotToolCard), a web search, a refusal, or an error.
import type { CopilotEvent } from '~/copilot/copilotTypes'
import { copilotKindIcon, copilotUrlHost } from '~/copilot/copilotTypes'

const props = defineProps<{
  event: CopilotEvent
  /** True when this is the streaming tail of the turn — shows a blinking caret. */
  active?: boolean
  /** A crew lane's session: nothing here can be answered or retried (it would go to
   *  the main conversation, not the lane). */
  readonly?: boolean
}>()

const { t } = useI18n({ useScope: 'global' })
const { regenerate, isStreaming, send } = useCopilot()

/** Answering a step's question is just the next user turn — one conversation, so
 *  the model still has the widget it was building in context. */
function answer(text: string) {
  if (props.readonly || isStreaming.value) return
  void send(text)
}

const nodeIcon = computed(() => {
  switch (props.event.type) {
    case 'thinking': return 'i-lucide-brain'
    case 'text': return 'i-lucide-file-text'
    case 'tool': return copilotKindIcon(props.event.kind)
    case 'search': return 'i-lucide-globe'
    case 'refusal': return 'i-lucide-shield-alert'
    case 'auth_gate': return 'i-lucide-key-round'
    case 'error': return 'i-lucide-triangle-alert'
    case 'interrupted': return 'i-lucide-unplug'
    default: return 'i-lucide-dot'
  }
})

const nodeColor = computed(() => {
  if (props.event.type === 'auth_gate') return 'text-muted'
  if (props.event.type === 'error') return 'text-error'
  if (props.event.type === 'interrupted') return 'text-muted'
  if (props.event.type === 'refusal') return 'text-warning'
  if (props.event.type === 'thinking') return 'text-muted'
  if (props.event.type === 'text' || props.event.type === 'search') return 'text-muted'
  return 'text-primary'
})

// Reasoning is collapsible; open while it streams, foldable once done.
const reasoningOpen = ref(true)

/** An error written by the server run engine carries a machine code (see
 *  ~/copilot/copilotRun.ts); translate it here so a turn settled on the server reads
 *  the same as one settled in this tab. The server's wording is the fallback. */
const errorText = computed(() => {
  const e = props.event
  if (e.type !== 'error') return ''
  switch (e.code) {
    case 'insufficient_credits': return t('copilot.needCreditsInline')
    case 'ai_unavailable': return t('copilot.aiUnavailableInline')
    case 'ai_rate_limited': return t('copilot.aiRateLimitedInline')
    case 'timeout': return t('copilot.runTimeoutInline')
    case 'interrupted': return t('copilot.streamInterruptedInline')
    case 'failed': return t('copilot.error', { msg: e.message })
    default: return e.message
  }
})
</script>

<template>
  <div class="copilot-node relative flex gap-2.5 pb-2">
    <!-- Rail + node dot -->
    <div class="relative flex w-5 shrink-0 justify-center">
      <span class="absolute inset-y-0 w-px bg-default" aria-hidden="true" />
      <span
        class="copilot-dot relative z-10 mt-0.5 flex size-5 items-center justify-center rounded-full border border-default bg-default"
      >
        <UIcon :name="nodeIcon" class="size-3" :class="nodeColor" />
      </span>
    </div>

    <!-- Content -->
    <div class="min-w-0 flex-1 pt-0.5 text-sm">
      <!-- Reasoning -->
      <div v-if="event.type === 'thinking'" class="rounded-md">
        <button
          type="button"
          class="flex items-center gap-1 text-xs font-medium text-muted transition-colors hover:text-toned"
          @click="reasoningOpen = !reasoningOpen"
        >
          <span>{{ t('copilot.reasoning') }}</span>
          <span v-if="!event.done" class="copilot-shimmer">…</span>
          <UIcon :name="reasoningOpen ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'" class="size-3" />
        </button>
        <p
          v-if="reasoningOpen"
          class="mt-1 whitespace-pre-wrap break-words font-mono text-[11px] italic leading-relaxed text-dimmed"
        >{{ event.text }}</p>
      </div>

      <!-- Answer text -->
      <CopilotAnswer v-else-if="event.type === 'text'" :text="event.text" :active="active" />

      <!-- Tool / connection / action step. A step that came back with a QUESTION
           puts its answers under the card, not inside it: the one moment the
           Copilot is waiting on the user must not be hidden behind a disclosure
           triangle. Picking one sends it as the next turn. -->
      <template v-else-if="event.type === 'tool'">
        <!-- A run_agents step is a crew: the board, every lane's session one click away. -->
        <CopilotCrewBoard v-if="event.crew" :event="event" />
        <CopilotToolCard v-else :event="event" />
        <CommonChoiceOptions
          v-if="event.ask?.options?.length"
          class="mt-1.5"
          :options="event.ask.options"
          :selected="event.ask.selected"
          :label="event.ask.selected ? t('copilot.chose') : t('copilot.answer')"
          :disabled="readonly || isStreaming"
          @select="answer"
        />
      </template>

      <!-- Web search -->
      <div v-else-if="event.type === 'search'" class="overflow-hidden rounded-md border border-default bg-elevated/40 text-xs">
        <div class="flex items-start gap-2 px-2.5 py-2">
          <UIcon name="i-lucide-globe" class="mt-0.5 size-3.5 shrink-0 text-muted" />
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-2">
              <span class="font-medium text-highlighted">{{ t('copilot.searching') }}</span>
              <UIcon v-if="event.status === 'running'" name="i-lucide-loader-2" class="size-3 shrink-0 animate-spin text-muted" />
              <UIcon v-else-if="event.status === 'error'" name="i-lucide-x" class="size-3 shrink-0 text-error" />
              <span
                v-else-if="event.results?.length"
                class="shrink-0 rounded-full border border-default px-1.5 py-px font-mono text-[10px] text-dimmed"
              >
                {{ t('copilot.searchSources', { count: event.results.length }) }}
              </span>
            </div>
            <p v-if="event.query" class="mt-0.5 truncate font-mono text-[11px] text-muted">“{{ event.query }}”</p>
          </div>
        </div>
        <ul v-if="event.results?.length" class="border-t border-default/60">
          <li v-for="(r, i) in event.results" :key="i">
            <a
              :href="r.url"
              target="_blank"
              rel="noopener noreferrer"
              class="flex items-center gap-2 px-2.5 py-1.5 transition-colors hover:bg-elevated"
            >
              <span class="flex size-4 shrink-0 items-center justify-center rounded bg-default font-mono text-[9px] text-dimmed">{{ i + 1 }}</span>
              <span class="min-w-0 flex-1 truncate text-toned">{{ r.title || copilotUrlHost(r.url) }}</span>
              <span class="shrink-0 font-mono text-[10px] text-dimmed">{{ copilotUrlHost(r.url) }}</span>
            </a>
          </li>
        </ul>
        <p v-else-if="event.error" class="border-t border-default/60 px-2.5 py-1.5 text-error">{{ event.error }}</p>
      </div>

      <!-- Refusal -->
      <div v-else-if="event.type === 'refusal'" class="rounded-md border border-warning/40 bg-warning/5 px-2 py-1.5 text-xs text-warning">
        {{ event.text || t('copilot.refused') }}
      </div>

      <!-- Sign in / add API key -->
      <WidgetsAiGateBanner v-else-if="event.type === 'auth_gate'" surface="copilot" class="w-full" />

      <!-- Interrupted (page reloaded mid-run): widgets finish in the background -->
      <div v-else-if="event.type === 'interrupted'" class="rounded-md border border-default bg-elevated/40 px-2 py-1.5 text-xs text-muted">
        <p class="flex items-start gap-1.5">
          <UIcon name="i-lucide-unplug" class="mt-0.5 size-3.5 shrink-0" />
          <span>{{ t('copilot.interrupted') }}</span>
        </p>
        <UButton
          v-if="!readonly"
          size="xs"
          color="neutral"
          variant="soft"
          class="mt-1.5"
          icon="i-lucide-rotate-cw"
          :disabled="isStreaming"
          :ui="{ base: 'py-0 px-1 min-h-0 text-[10px] gap-0.5', leadingIcon: 'size-3' }"
          @click="regenerate()"
        >
          {{ t('copilot.retry') }}
        </UButton>
      </div>

      <!-- Error -->
      <div v-else-if="event.type === 'error'" class="rounded-md border border-error/40 bg-error/5 px-2 py-1.5 text-xs text-error">
        <p>{{ errorText }}</p>
        <UButton
          v-if="!readonly"
          size="xs"
          color="error"
          variant="soft"
          class="mt-1.5"
          icon="i-lucide-rotate-cw"
          :disabled="isStreaming"
          :ui="{ base: 'py-0 px-1 min-h-0 text-[10px] gap-0.5', leadingIcon: 'size-3' }"
          @click="regenerate()"
        >
          {{ t('copilot.retry') }}
        </UButton>
      </div>
    </div>
  </div>
</template>
