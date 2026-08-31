<script setup lang="ts">
// The "Test" view of the builder: a real agentic conversation with the agent as
// configured — the tool loop runs here (browser-direct Anthropic in private/BYOK
// mode, the credit-gated /api/agents/stream proxy in platform mode) and each
// assistant turn renders as a step timeline: tool calls, web searches, and the
// streamed answer. The transcript is per-agent and in-memory (session-scoped);
// switching agents shows that agent's own chat. In private mode with no API key we
// nudge the user to Settings → General rather than silently failing.
import { displayAnswerTokens, formatTokens } from '~/codegen/usage'
import type { Agent } from '~/agents/contract'
import { resolveRunModel, type AgentChatMessage, type AgentRunEvent } from '~/agents/runContract'
import { agentToolKind, agentToolTitle } from '~/agents/agentTools'
import { useSettings } from '~/composables/settings/useSettings'

const props = defineProps<{ agent: Agent }>()

const { t } = useI18n({ useScope: 'global' })
const run = useAgentRun()
const { openSettings } = useSettings()

const input = ref('')
const scroller = ref<HTMLElement | null>(null)
// Plain ref, not useTemplateRef: the latter throws under mountSuspended in tests.
const composer = ref<{ vanishAndSubmit: () => void } | null>(null)

const agentChatPlaceholders = computed(() => [
  'Analyze the current market trends',
  'What are the top gainers today?',
  'Show me portfolio insights',
  'Help me optimize my positions'
])

const messages = computed(() => run.messagesFor(props.agent.id))
const status = computed(() => run.statusFor(props.agent.id))
const streaming = computed(() => status.value === 'streaming')
const isEmpty = computed(() => messages.value.length === 0)
const runModel = computed(() => resolveRunModel(props.agent).replace(/^claude-/, ''))

function scrollToBottom() {
  nextTick(() => {
    const el = scroller.value
    if (el) el.scrollTop = el.scrollHeight
  })
}

// Follow the stream + new turns (and new tool steps) to the bottom.
watch(() => messages.value.map((m) => `${m.content}:${m.events?.length ?? 0}`).join('|'), scrollToBottom)
watch(() => props.agent.id, scrollToBottom)

async function submit() {
  const text = input.value
  if (!text.trim() || streaming.value) return
  input.value = ''
  await run.send(props.agent, text)
}

const examples = computed(() => [
  t('agents.run.example1'),
  t('agents.run.example2'),
  t('agents.run.example3')
])

// ── Step-timeline helpers ──

/** Lucide icon per tool kind (agentToolKind). */
const KIND_ICONS: Record<string, string> = {
  search: 'i-lucide-globe',
  db: 'i-lucide-database',
  market: 'i-lucide-chart-candlestick',
  social: 'i-lucide-message-circle',
  vector: 'i-lucide-box',
  account: 'i-lucide-wallet',
  widget: 'i-lucide-layout-grid',
  link: 'i-lucide-link',
  build: 'i-lucide-hammer',
  trade: 'i-lucide-arrow-left-right',
  plug: 'i-lucide-plug',
  memory: 'i-lucide-database',
  signal: 'i-lucide-zap'
}
function toolIcon(name: string): string {
  return KIND_ICONS[agentToolKind(name)] ?? 'i-lucide-wrench'
}

/** Whether a settled assistant turn already shows its text via text events (so the
 *  content fallback would be a duplicate). */
function hasTextEvents(m: AgentChatMessage): boolean {
  return !!m.events?.some((e) => e.type === 'text' && e.text)
}

function answerTokenCount(m: AgentChatMessage): number {
  return displayAnswerTokens(m.usage, m.content)
}

/** A short one-liner for a step chip (query for searches, title for tools). */
function stepLabel(e: AgentRunEvent): string {
  if (e.type === 'search') return e.query ? `${t('agents.run.stepSearch')} · ${e.query}` : t('agents.run.stepSearch')
  if (e.type === 'tool') return agentToolTitle(e.name)
  return ''
}
</script>

<template>
  <div class="flex min-h-0 flex-col" :style="{ '--a': agent.accent }">
    <!-- Sub-header: which model this run uses + clear. -->
    <div class="flex shrink-0 items-center gap-2 border-b border-default px-3 py-1.5">
      <UIcon name="i-lucide-sparkles" class="size-3.5" :style="{ color: agent.accent }" />
      <span class="text-[11px] font-medium text-muted">{{ runModel }}</span>
      <UButton
        v-if="!isEmpty"
        class="ml-auto"
        icon="i-lucide-eraser"
        color="neutral"
        variant="ghost"
        size="xs"
        :label="$t('agents.run.clear')"
        @click="run.reset(agent.id)"
      />
    </div>

    <!-- Transcript. -->
    <div ref="scroller" class="min-h-0 flex-1 overflow-y-auto px-3 py-3">
      <!-- Empty state: greeting + example prompts (+ key nudge when unset). -->
      <div v-if="isEmpty" class="flex flex-col items-center gap-3 py-6 text-center">
        <span
          class="flex size-11 items-center justify-center rounded-2xl border"
          :style="{
            color: agent.accent,
            borderColor: `color-mix(in oklch, ${agent.accent} 40%, transparent)`,
            backgroundColor: `color-mix(in oklch, ${agent.accent} 12%, transparent)`
          }"
        >
          <UIcon :name="agent.icon" class="size-5" />
        </span>
        <p class="text-[13px] leading-snug text-muted">{{ $t('agents.run.emptyBody', { name: agent.name }) }}</p>

        <div v-if="run.mode.value === 'private' && !run.hasKey.value" class="w-full rounded-lg border border-warning/40 bg-warning/10 p-2.5 text-left">
          <p class="text-[12px] font-medium text-highlighted">{{ $t('agents.run.needKeyTitle') }}</p>
          <p class="mt-0.5 text-[11px] leading-snug text-muted">{{ $t('agents.run.needKeyBody') }}</p>
          <UButton
            class="mt-1.5"
            icon="i-lucide-key-round"
            color="warning"
            variant="subtle"
            size="xs"
            :label="$t('agents.run.needKeyCta')"
            @click="openSettings('general')"
          />
        </div>

        <div v-else class="flex flex-col items-stretch gap-1.5 self-stretch">
          <button
            v-for="(ex, i) in examples"
            :key="i"
            type="button"
            class="rounded-lg border border-default px-2.5 py-1.5 text-left text-[12px] text-muted transition hover:text-highlighted"
            @click="input = ex"
          >
            {{ ex }}
          </button>
        </div>
      </div>

      <!-- Messages. -->
      <ul v-else class="flex flex-col gap-3">
        <li v-for="m in messages" :key="m.id" class="flex flex-col gap-1">
          <template v-if="m.role === 'user'">
            <div class="ml-auto max-w-[85%] rounded-2xl rounded-br-sm bg-elevated px-3 py-1.5 text-[13px] text-highlighted">
              <p class="whitespace-pre-wrap break-words">{{ m.content }}</p>
            </div>
          </template>
          <template v-else>
            <div class="flex items-start gap-2">
              <span
                class="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border"
                :style="{
                  color: agent.accent,
                  borderColor: `color-mix(in oklch, ${agent.accent} 40%, transparent)`
                }"
              >
                <UIcon :name="agent.icon" class="size-3.5" />
              </span>
              <div class="min-w-0 flex-1 text-[13px]">
                <!-- Step timeline: tool/search chips interleaved with streamed text. -->
                <template v-for="e in m.events ?? []" :key="e.id">
                  <CodeMarkdownBody v-if="e.type === 'text' && e.text" :source="e.text" class="text-default" />
                  <div
                    v-else-if="e.type !== 'text'"
                    class="my-1 flex items-center gap-1.5 rounded-md border border-default bg-elevated/50 px-2 py-1"
                  >
                    <UIcon
                      :name="e.type === 'search' ? KIND_ICONS.search! : toolIcon(e.name)"
                      class="size-3 shrink-0 text-muted"
                    />
                    <span class="truncate font-mono text-[11px] text-muted">{{ stepLabel(e) }}</span>
                    <span v-if="e.type === 'search' && e.status === 'done'" class="text-[10px] text-dimmed">
                      {{ t('agents.run.stepResults', { n: e.results.length }) }}
                    </span>
                    <UIcon
                      :name="e.status === 'running' ? 'i-lucide-loader-2' : e.status === 'error' ? 'i-lucide-x' : 'i-lucide-check'"
                      class="ml-auto size-3 shrink-0"
                      :class="e.status === 'running' ? 'animate-spin text-dimmed' : e.status === 'error' ? 'text-error' : 'text-success'"
                    />
                  </div>
                </template>

                <!-- Fallback text: error notes, stopped/empty markers, legacy turns. -->
                <CodeMarkdownBody
                  v-if="m.content && (m.error || !hasTextEvents(m))"
                  :source="m.content"
                  :class="m.error ? 'text-error' : 'text-default'"
                />
                <span
                  v-else-if="!m.content && !(m.events ?? []).length"
                  class="inline-flex gap-1 py-1 text-dimmed"
                >
                  <span class="typing-dot">●</span>
                  <span class="typing-dot" style="animation-delay: 0.15s">●</span>
                  <span class="typing-dot" style="animation-delay: 0.3s">●</span>
                </span>
                <p
                  v-if="answerTokenCount(m) > 0"
                  class="mt-1 text-[10px] tabular-nums text-dimmed"
                >
                  {{ $t('agents.runs.tokens', { n: formatTokens(answerTokenCount(m)) }) }}
                </p>
              </div>
            </div>
          </template>
        </li>
      </ul>
    </div>

    <!-- Composer. -->
    <div class="shrink-0 border-t border-default p-2 flex flex-col gap-1.5">
      <CommonPlaceholdersAndVanishInput
        ref="composer"
        v-model="input"
        :placeholders="agentChatPlaceholders"
        :disabled="streaming"
        @vanish="submit"
      />
      <div class="flex items-end justify-between gap-1.5">
        <AccountMessagesEmojiTrigger
          :stickers="false"
          side="top"
          align="start"
          @select="(value) => { input += value }"
        />
        <div class="flex items-end gap-1.5">
        <UButton
          v-if="streaming"
          icon="i-lucide-square"
          color="neutral"
          variant="soft"
          size="xs"
          square
          :aria-label="$t('agents.run.stop')"
          @click="run.stop(agent.id)"
        />
        <UButton
          v-else
          icon="i-lucide-arrow-up"
          color="primary"
          size="xs"
          square
          :disabled="!input.trim()"
          :aria-label="$t('agents.run.send')"
          @click="composer?.vanishAndSubmit()"
        />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.typing-dot {
  animation: typing 1s ease-in-out infinite;
  font-size: 6px;
  line-height: 1;
}
@keyframes typing {
  0%, 100% { opacity: 0.3; }
  50% { opacity: 1; }
}
@media (prefers-reduced-motion: reduce) {
  .typing-dot { animation: none; }
}
</style>
