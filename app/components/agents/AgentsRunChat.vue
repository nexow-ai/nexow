<script setup lang="ts">
// The "Test" view of the builder: a real conversation with the agent as configured.
// Runs via useAgentRun — browser-direct Anthropic in private/BYOK mode, or the
// credit-gated /api/agents/run proxy in platform mode — so the agent is workable now
// without the deferred cloud runtime. The transcript is per-agent and in-memory
// (session-scoped); switching agents shows that agent's own chat. In private mode with
// no API key we nudge the user to Settings → General rather than silently failing.
import type { Agent } from '~/agents/contract'
import { resolveRunModel } from '~/agents/runContract'
import { useSettings } from '~/composables/settings/useSettings'

const props = defineProps<{ agent: Agent }>()

const { t } = useI18n()
const run = useAgentRun()
const { openSettings } = useSettings()

const input = ref('')
const scroller = ref<HTMLElement | null>(null)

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

// Follow the stream + new turns to the bottom.
watch(() => messages.value.map((m) => m.content).join('|'), scrollToBottom)
watch(() => props.agent.id, scrollToBottom)

async function submit() {
  const text = input.value
  if (!text.trim() || streaming.value) return
  input.value = ''
  await run.send(props.agent, text)
}

function onKeydown(e: KeyboardEvent) {
  // Enter sends; Shift/Ctrl+Enter inserts a newline.
  if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
    e.preventDefault()
    void submit()
  }
}

const examples = computed(() => [
  t('agents.run.example1'),
  t('agents.run.example2'),
  t('agents.run.example3')
])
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
                <p
                  v-if="m.content"
                  class="whitespace-pre-wrap break-words"
                  :class="m.error ? 'text-error' : 'text-default'"
                >{{ m.content }}</p>
                <span v-else class="inline-flex gap-1 py-1 text-dimmed">
                  <span class="typing-dot">●</span>
                  <span class="typing-dot" style="animation-delay: 0.15s">●</span>
                  <span class="typing-dot" style="animation-delay: 0.3s">●</span>
                </span>
              </div>
            </div>
          </template>
        </li>
      </ul>
    </div>

    <!-- Composer. -->
    <div class="shrink-0 border-t border-default p-2">
      <div class="flex items-end gap-1.5 rounded-xl border border-default bg-default px-2 py-1.5 focus-within:border-[var(--a)]">
        <UTextarea
          v-model="input"
          :rows="1"
          :maxrows="5"
          autoresize
          variant="none"
          size="sm"
          :placeholder="$t('agents.run.placeholder', { name: agent.name })"
          :ui="{ base: 'p-0 resize-none' }"
          class="flex-1"
          @keydown="onKeydown"
        />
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
          @click="submit"
        />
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
