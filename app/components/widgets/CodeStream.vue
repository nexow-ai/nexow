<script setup lang="ts">
import { computed, ref } from 'vue'
import { useWidgetGeneration } from '~/composables/codegen/useWidgetGeneration'
import { useGenerationStatus } from '~/composables/codegen/useGenerationStatus'
import { venueFromDocPath } from '~/codegen/activity'

// The live build stage: while a widget is being written, the composer grows into
// this glass panel and the widget's source lands in it line by line.
//
// The window itself — highlighting, the per-line materialize, the eased camera —
// is CodeStreamView, shared with the Copilot's build step so both surfaces show a
// build the same way. This component is the STAGE around it: which widget's
// stream to show, what the model is doing, and the references it pulled.
//
// The reasoning lives in the pending chat bubble (WidgetsGenerationActivity's compact
// form), so it stays where the turn itself is. The one exception is the empty slot:
// until the first line lands, the stage shows the reasoning's latest line instead of
// a quote — the wait is where the eye is, and a joke there hid the model's progress.
const props = defineProps<{ widgetId: string }>()

const { t } = useI18n({ useScope: 'global' })
const { streamedCode, streamPath, thinking, docReads, searches, probes, agents } = useWidgetGeneration(props.widgetId)
const { statusLabel, busy } = useGenerationStatus(props.widgetId)

const lineCount = ref(0)
const hasCode = computed(() => lineCount.value > 0)
// Highlight by the file being written (README.md is not JavaScript); the highlighter
// takes an extension and falls back to JS for anything it does not know.
const language = computed(() => streamPath.value.split('.').pop() || 'js')
// The reasoning's newest line, tail-clipped so the live end stays in view.
const thought = computed(() => {
  const line = thinking.value.trim().split('\n').at(-1)?.trim() ?? ''
  return line.length > 160 ? `…${line.slice(-160).replace(/^\S*\s/, '')}` : line
})

// ---- References being pulled + endpoint probes ------------------------------
// Probes carry their `agent` tag: the verifier's run concurrently with the model's
// prose round, and attributing them is what makes the second worker legible here.
const chips = computed(() => [
  ...docReads.value.map((d) => ({
    key: `doc-${d.path}`,
    done: d.done,
    icon: 'i-lucide-book-open-text',
    label: venueFromDocPath(d.path).toUpperCase() || d.path
  })),
  ...searches.value.map((s, i) => ({
    key: `search-${i}`,
    done: s.done,
    icon: 'i-lucide-globe',
    label: s.query
  })),
  ...probes.value.map((p, i) => ({
    key: `probe-${p.host}-${i}`,
    done: p.done,
    icon: 'i-lucide-radio-tower',
    label: p.agent ? `${t('widget.activity.verifier')} · ${p.host}` : p.host
  }))
])

// ---- Concurrent agent lanes (the verifier) ----------------------------------
const agentLanes = computed(() =>
  agents.value.map((a) => ({
    key: `agent-${a.id}`,
    working: a.state === 'working',
    issues: a.issues ?? 0,
    icon: a.state === 'working' ? 'i-lucide-loader-circle' : a.issues ? 'i-lucide-wrench' : 'i-lucide-shield-check',
    label:
      a.state === 'working'
        ? a.count
          ? t('widget.activity.verifierChecking', { count: a.count })
          : t('widget.activity.verifierWorking')
        : a.issues
          ? t('widget.activity.verifierIssues', { count: a.issues })
          : t('widget.activity.verifierClean')
  }))
)
</script>

<template>
  <div class="code-stream" aria-readonly="true">
    <!-- Status strip: what it's doing, and how much it has written.
         This is the ONLY live region here — hundreds of lines land per build, and
         announcing each one would make the panel unusable with a screen reader, so
         the one-sentence status is what gets spoken. (Keep the comment inside the
         root: a comment beside it would make this a multi-root component and drop
         its attributes.) -->
    <div class="code-stream-bar" role="status" aria-live="polite">
      <UIcon
        :name="busy ? 'i-lucide-loader-circle' : 'i-lucide-check'"
        :class="['size-3 shrink-0', busy ? 'animate-spin text-primary' : 'text-primary']"
      />
      <span class="min-w-0 flex-1 truncate">{{ statusLabel }}</span>
      <span v-if="hasCode" class="code-stream-count tabular-nums">
        {{ $t('widget.stream.lines', { count: lineCount }) }}
      </span>
    </div>

    <!-- Reference reads / web searches / endpoint probes, while they're happening,
         and the concurrent agent lanes (the verifier) working alongside the model. -->
    <div v-if="chips.length || agentLanes.length" class="code-stream-chips">
      <span v-for="a in agentLanes" :key="a.key" class="code-stream-chip code-stream-chip--agent">
        <UIcon
          :name="a.icon"
          :class="['size-2.5 shrink-0', a.working ? 'animate-spin text-primary' : a.issues ? 'text-warning' : 'text-success']"
        />
        <span class="cs-chip-label truncate">{{ a.label }}</span>
      </span>
      <span v-for="c in chips" :key="c.key" class="code-stream-chip">
        <UIcon
          :name="c.done ? 'i-lucide-check' : 'i-lucide-loader-circle'"
          :class="['size-2.5 shrink-0', c.done ? 'text-success' : 'animate-spin text-primary']"
        />
        <UIcon :name="c.icon" class="size-2.5 shrink-0 opacity-70" />
        <span class="cs-chip-label truncate">{{ c.label }}</span>
      </span>
    </div>

    <CodeStreamView :code="streamedCode" :busy="busy" :language="language" @lines="lineCount = $event">
      <template #empty>
        <p class="code-stream-idle">
          <CodeStreamWaitingCube :size="14" />
          <span v-if="thought" class="code-stream-thought">{{ thought }}</span>
          <CodeStreamWaitingQuote v-else />
        </p>
      </template>
    </CodeStreamView>
  </div>
</template>

<style scoped>
.code-stream {
  position: relative;
  display: flex;
  min-height: 0;
  flex-direction: column;
  overflow: hidden;
  border-radius: calc(var(--ui-radius) * 2.5);
  border: 1px solid color-mix(in oklch, var(--ui-primary) 24%, var(--ui-border));
  background:
    linear-gradient(
      180deg,
      color-mix(in oklch, var(--ui-bg-elevated) 62%, transparent),
      color-mix(in oklch, var(--ui-bg) 74%, transparent)
    );
  backdrop-filter: blur(14px) saturate(140%);
  -webkit-backdrop-filter: blur(14px) saturate(140%);
  box-shadow:
    inset 0 1px 0 color-mix(in oklch, white 12%, transparent),
    0 12px 36px -18px color-mix(in oklch, var(--ui-primary) 60%, transparent);
  animation: code-stream-in 0.36s cubic-bezier(0.22, 1, 0.36, 1) both;
  /* Sized by its host (the grown composer), which can be a maximized widget or a
     box dragged down to a few rows — every strip below is free to shrink. */
  container: code-stream / inline-size;
}

/* The mirror of the vanish: the pane condenses INTO place instead of shredding. */
@keyframes code-stream-in {
  from {
    opacity: 0;
    transform: scaleY(0.9) translateY(10px);
    filter: blur(6px);
  }
  to {
    opacity: 1;
    transform: none;
    filter: blur(0);
  }
}

.code-stream-bar {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 0.375rem;
  border-bottom: 1px solid color-mix(in oklch, var(--ui-border) 70%, transparent);
  padding: 0.35rem 0.55rem;
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.01em;
  color: var(--ui-text-highlighted);
}

.code-stream-count {
  flex-shrink: 0;
  border-radius: 9999px;
  background: color-mix(in oklch, var(--ui-primary) 12%, transparent);
  padding: 0.05rem 0.35rem;
  font-size: 9.5px;
  font-weight: 650;
  color: var(--ui-primary);
}

.code-stream-chips {
  display: flex;
  flex-shrink: 0;
  flex-wrap: wrap;
  gap: 0.25rem;
  padding: 0.35rem 0.55rem 0;
}

.code-stream-chip {
  display: inline-flex;
  min-width: 0;
  max-width: 100%;
  align-items: center;
  gap: 0.2rem;
  border-radius: 9999px;
  border: 1px solid color-mix(in oklch, var(--ui-border) 80%, transparent);
  background: color-mix(in oklch, var(--ui-bg) 45%, transparent);
  padding: 0.05rem 0.35rem;
  font-size: 9.5px;
  font-weight: 550;
  color: var(--ui-text-muted);
}

/* An agent lane reads as a WORKER, not a reference — slightly stronger border so
   the verifier is visible as a second participant of the build at a glance. */
.code-stream-chip--agent {
  border-color: color-mix(in oklch, var(--ui-primary) 35%, var(--ui-border));
  color: var(--ui-text-highlighted);
}

/* Wide stage: room for the whole query. Narrow: clip it rather than let one chip
   own the row. */
.cs-chip-label {
  max-width: 7rem;
}

@container code-stream (min-width: 30rem) {
  .cs-chip-label {
    max-width: 16rem;
  }
}

/* Nothing written yet: hold the middle of the window rather than sitting in its top
   corner, where the pane reads as a failed render instead of a wait. Scoped to this
   stage — the same window in the Copilot fills its empty slot with prose. */
.code-stream :deep(.code-stream-pre) {
  display: flex;
  height: 100%;
  align-items: center;
  justify-content: center;
}

.code-stream-idle {
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  color: var(--ui-text-dimmed);
}

.code-stream-thought {
  max-width: min(36rem, 80%);
  font-style: italic;
  line-height: 1.45;
  color: var(--ui-text-muted);
}

@media (prefers-reduced-motion: reduce) {
  .code-stream {
    animation: none;
  }
}
</style>
