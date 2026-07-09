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
}>()

const { t } = useI18n()

const nodeIcon = computed(() => {
  switch (props.event.type) {
    case 'thinking': return 'i-lucide-brain'
    case 'text': return 'i-lucide-terminal'
    case 'tool': return copilotKindIcon(props.event.kind)
    case 'search': return 'i-lucide-globe'
    case 'refusal': return 'i-lucide-shield-alert'
    case 'error': return 'i-lucide-triangle-alert'
    default: return 'i-lucide-dot'
  }
})

const nodeColor = computed(() => {
  if (props.event.type === 'error') return 'text-error'
  if (props.event.type === 'refusal') return 'text-warning'
  if (props.event.type === 'thinking') return 'text-muted'
  return 'text-primary'
})

// Reasoning is collapsible; open while it streams, foldable once done.
const reasoningOpen = ref(true)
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
      <p v-else-if="event.type === 'text'" class="copilot-answer whitespace-pre-wrap break-words leading-relaxed text-default">{{ event.text }}<span v-if="active" class="copilot-caret" aria-hidden="true">▋</span></p>

      <!-- Tool / connection / action step -->
      <CopilotToolCard v-else-if="event.type === 'tool'" :event="event" />

      <!-- Web search -->
      <div v-else-if="event.type === 'search'" class="overflow-hidden rounded-md border border-default bg-elevated/50 text-xs">
        <div class="flex items-center gap-2 px-2 py-1.5">
          <UIcon name="i-lucide-globe" class="size-3.5 shrink-0 text-primary" />
          <span class="font-mono font-medium text-highlighted">{{ t('copilot.searching') }}</span>
          <span v-if="event.query" class="min-w-0 flex-1 truncate font-mono text-muted">{{ event.query }}</span>
          <span v-else class="flex-1" />
          <UIcon v-if="event.status === 'running'" name="i-lucide-loader-2" class="size-3.5 shrink-0 animate-spin text-primary" />
          <UIcon v-else-if="event.status === 'error'" name="i-lucide-x" class="size-3.5 shrink-0 text-error" />
          <span v-else-if="event.results" class="shrink-0 font-mono text-[10px] text-dimmed">{{ event.results.length }}</span>
        </div>
        <ul v-if="event.results?.length" class="border-t border-default/60">
          <li v-for="(r, i) in event.results" :key="i">
            <a
              :href="r.url"
              target="_blank"
              rel="noopener noreferrer"
              class="flex items-center gap-2 px-2 py-1 transition-colors hover:bg-elevated"
            >
              <UIcon name="i-lucide-arrow-up-right" class="size-3 shrink-0 text-dimmed" />
              <span class="min-w-0 flex-1 truncate text-toned">{{ r.title }}</span>
              <span class="shrink-0 font-mono text-[10px] text-dimmed">{{ copilotUrlHost(r.url) }}</span>
            </a>
          </li>
        </ul>
        <p v-else-if="event.error" class="border-t border-default/60 px-2 py-1 text-error">{{ event.error }}</p>
      </div>

      <!-- Refusal -->
      <div v-else-if="event.type === 'refusal'" class="rounded-md border border-warning/40 bg-warning/5 px-2 py-1.5 text-xs text-warning">
        {{ event.text || t('copilot.refused') }}
      </div>

      <!-- Error -->
      <div v-else-if="event.type === 'error'" class="rounded-md border border-error/40 bg-error/5 px-2 py-1.5 text-xs text-error">
        {{ event.message }}
      </div>
    </div>
  </div>
</template>
