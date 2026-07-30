<script setup lang="ts">
// A widget build, inside the Copilot timeline.
//
// The step that builds a widget used to render like every other tool call: the
// input JSON on top, the result string underneath. But a build is not a lookup —
// it is the app writing a program, and that is worth watching. So this step shows
// the module ARRIVING: highlighted, line by line, in a small window that follows
// the writer (CodeStreamView, the same engine as the widget build stage).
//
// Where the code comes from, in order:
//   1. the live stream for that widget id (useWidgetGeneration.streamedCode),
//   2. its saved active version — for a step re-read from History, or reopened
//      after the build finished and the live buffer was reset by the next turn.
// The conversation itself never stores the source: a build already lives in the
// widget's own version history, and copying it onto the thread would double every
// module in IndexedDB and in the thread's cloud replication.
import { computed, ref, watch } from 'vue'
import type { CopilotBuildRef } from '~/copilot/copilotTypes'
import { useWidgetGeneration } from '~/composables/codegen/useWidgetGeneration'
import { useGenerationStatus } from '~/composables/codegen/useGenerationStatus'
import { getActiveVersion } from '~/widgets/db'

const props = defineProps<{
  build: CopilotBuildRef
  /** The owning step is still running. */
  running?: boolean
}>()

const { t } = useI18n({ useScope: 'global' })

const { streamedCode, generating } = useWidgetGeneration(props.build.widgetId)
const { statusLabel } = useGenerationStatus(props.build.widgetId)

/** The persisted source, loaded only when there is no live stream to show. */
const saved = ref('')
const loading = ref(false)

async function loadSaved(): Promise<void> {
  if (loading.value || streamedCode.value) return
  loading.value = true
  try {
    const version = await getActiveVersion(props.build.widgetId)
    saved.value = version?.code ?? ''
  } catch {
    // A build whose widget was since deleted simply has nothing to show.
    saved.value = ''
  } finally {
    loading.value = false
  }
}

// Load the saved version whenever the live buffer is (or becomes) empty: on mount
// for a settled step, and again when a later turn clears the buffer for the same
// widget — the card must not blank out just because another build started.
watch(
  [streamedCode, generating],
  ([code, busy]) => {
    if (!code && !busy) void loadSaved()
  },
  { immediate: true }
)

const code = computed(() => streamedCode.value || saved.value)
const busy = computed(() => props.running === true || generating.value)
const lineCount = ref(0)

/** The strip above the window: what it's doing, then what it produced. */
const label = computed(() => {
  if (busy.value) return statusLabel.value
  if (!code.value) return t('copilot.build.empty')
  return props.build.mode === 'refine' ? t('copilot.build.updated') : t('copilot.build.built')
})
</script>

<template>
  <div class="copilot-build">
    <div class="copilot-build-bar" role="status" aria-live="polite">
      <UIcon
        :name="busy ? 'i-lucide-loader-circle' : 'i-lucide-check'"
        :class="['size-3 shrink-0 text-primary', busy ? 'animate-spin' : '']"
      />
      <span class="min-w-0 flex-1 truncate">{{ label }}</span>
      <span v-if="lineCount" class="copilot-build-count tabular-nums">
        {{ t('widget.stream.lines', { count: lineCount }) }}
      </span>
    </div>

    <!-- A small window on purpose: it sits inside a chat step, and the whole
         module is one click away in the widget's own Code tab. -->
    <CodeStreamView
      :code="code"
      :busy="busy"
      max-height="13rem"
      @lines="lineCount = $event"
    >
      <template #empty>
        <p class="copilot-build-idle">
          <span class="copilot-build-dots"><i /><i /><i /></span>
          {{ t('widget.stream.waiting') }}
        </p>
      </template>
    </CodeStreamView>
  </div>
</template>

<style scoped>
.copilot-build {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border-radius: calc(var(--ui-radius) * 1.5);
  border: 1px solid color-mix(in oklch, var(--ui-primary) 22%, var(--ui-border));
  background: color-mix(in oklch, var(--ui-bg-elevated) 55%, transparent);
}

.copilot-build-bar {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 0.35rem;
  border-bottom: 1px solid color-mix(in oklch, var(--ui-border) 70%, transparent);
  padding: 0.25rem 0.45rem;
  font-size: 10px;
  font-weight: 600;
  color: var(--ui-text-highlighted);
}

.copilot-build-count {
  flex-shrink: 0;
  border-radius: 9999px;
  background: color-mix(in oklch, var(--ui-primary) 12%, transparent);
  padding: 0.02rem 0.3rem;
  font-size: 9px;
  font-weight: 650;
  color: var(--ui-primary);
}

.copilot-build-idle {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  font-size: 10.5px;
  color: var(--ui-text-dimmed);
}

.copilot-build-dots {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}

.copilot-build-dots i {
  display: block;
  height: 3px;
  width: 3px;
  border-radius: 9999px;
  background: var(--ui-primary);
  animation: copilot-build-dots 1.1s ease-in-out infinite;
}

.copilot-build-dots i:nth-child(2) {
  animation-delay: 150ms;
}

.copilot-build-dots i:nth-child(3) {
  animation-delay: 300ms;
}

@keyframes copilot-build-dots {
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
  .copilot-build-dots i {
    animation: none;
  }
}
</style>
