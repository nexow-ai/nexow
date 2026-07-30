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
const props = defineProps<{ widgetId: string }>()

const { streamedCode, thinking, docReads, searches } = useWidgetGeneration(props.widgetId)
const { statusLabel, busy } = useGenerationStatus(props.widgetId)

const lineCount = ref(0)
const hasCode = computed(() => lineCount.value > 0)

// ---- Pre-code state -------------------------------------------------------
// Before write_widget starts streaming there is nothing to show but intent, so the
// panel holds the reasoning + the references being read instead of an empty box.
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
  }))
])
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

    <!-- Reference reads / web searches, while they're happening. -->
    <div v-if="chips.length" class="code-stream-chips">
      <span v-for="c in chips" :key="c.key" class="code-stream-chip">
        <UIcon
          :name="c.done ? 'i-lucide-check' : 'i-lucide-loader-circle'"
          :class="['size-2.5 shrink-0', c.done ? 'text-success' : 'animate-spin text-primary']"
        />
        <UIcon :name="c.icon" class="size-2.5 shrink-0 opacity-70" />
        <span class="max-w-28 truncate">{{ c.label }}</span>
      </span>
    </div>

    <CodeStreamView :code="streamedCode" :busy="busy" @lines="lineCount = $event">
      <template #empty>
        <p v-if="thinking" class="whitespace-pre-wrap">{{ thinking }}</p>
        <p v-else class="code-stream-idle">
          <span class="code-stream-dots"><i /><i /><i /></span>
          {{ $t('widget.stream.waiting') }}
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

.code-stream-idle {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  color: var(--ui-text-dimmed);
}

.code-stream-dots {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}

.code-stream-dots i {
  display: block;
  height: 3px;
  width: 3px;
  border-radius: 9999px;
  background: var(--ui-primary);
  animation: cs-dots 1.1s ease-in-out infinite;
}

.code-stream-dots i:nth-child(2) {
  animation-delay: 150ms;
}

.code-stream-dots i:nth-child(3) {
  animation-delay: 300ms;
}

@keyframes cs-dots {
  0%,
  100% {
    opacity: 0.3;
    transform: translateY(0);
  }
  50% {
    opacity: 1;
    transform: translateY(-2px);
  }
}

@media (prefers-reduced-motion: reduce) {
  .code-stream,
  .code-stream-dots i {
    animation: none;
  }
}
</style>
