<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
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
// The reasoning has its OWN pane rather than standing in for the code window while
// it is empty. It used to live in that window's empty slot, which meant summarized
// thinking arrived as an unscrolled wall of text and then vanished mid-sentence the
// instant the first line of source landed. A build has two streams — the thought and
// the code — and this shows them as two, with the thought folding itself down to its
// last line (still one click from the whole trace) once the code takes over.
const props = defineProps<{ widgetId: string }>()

const { streamedCode, thinking, docReads, searches } = useWidgetGeneration(props.widgetId)
const { statusLabel, busy } = useGenerationStatus(props.widgetId)

const lineCount = ref(0)
const hasCode = computed(() => lineCount.value > 0)

// ---- References being pulled ----------------------------------------------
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

// ---- Reasoning -------------------------------------------------------------
// Summarized thinking streams in as prose with its own breaks; rendering it as one
// pre-wrapped blob is what made it unreadable. Split on the breaks it arrives with
// so each thought is a paragraph, and the newest one can be the lit line.
const thoughts = computed(() =>
  thinking.value
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
)

const lastThought = computed(() => thoughts.value.at(-1) ?? '')

/** null = follow the build (open until code lands); a boolean = the user decided. */
const manualOpen = ref<boolean | null>(null)
const reasoningOpen = computed(() => manualOpen.value ?? !hasCode.value)

// A fresh run empties the buffer before writing again — hand the pane back to the
// build so the next build's thinking opens on its own, however the last one was left.
watch(
  () => streamedCode.value === '',
  (empty) => { if (empty) manualOpen.value = null }
)

// Follow the thought as it streams, the same way the code window follows the writer.
const thoughtsEl = ref<HTMLElement | null>(null)
watch([thinking, reasoningOpen], async () => {
  if (!reasoningOpen.value) return
  await nextTick()
  const el = thoughtsEl.value
  if (el) el.scrollTop = el.scrollHeight
})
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

    <!-- The thought. Fills the stage while there is no code, folds to its last line
         once there is — never disappears, because "what was it thinking when it
         wrote that" is asked after the fact, not during. -->
    <div
      v-if="thinking"
      class="cs-think"
      :class="{ 'cs-think--open': reasoningOpen, 'cs-think--solo': !hasCode }"
    >
      <button
        type="button"
        class="cs-think-head"
        :aria-expanded="reasoningOpen"
        :title="reasoningOpen ? $t('widget.chat.hideReasoning') : $t('widget.chat.showReasoning')"
        @click="manualOpen = !reasoningOpen"
      >
        <UIcon name="i-lucide-brain" class="size-3 shrink-0 text-primary/80" />
        <span class="cs-think-title">{{ $t('widget.activity.reasoning') }}</span>
        <span v-if="!reasoningOpen" class="cs-think-peek">{{ lastThought }}</span>
        <UIcon
          :name="reasoningOpen ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'"
          class="size-3 shrink-0 opacity-60"
        />
      </button>

      <div v-if="reasoningOpen" ref="thoughtsEl" class="cs-think-body">
        <p
          v-for="(thought, i) in thoughts"
          :key="i"
          class="cs-thought"
          :class="{ 'cs-thought--current': busy && i === thoughts.length - 1 }"
        >{{ thought }}</p>
      </div>
    </div>

    <!-- Reference reads / web searches, while they're happening. -->
    <div v-if="chips.length" class="code-stream-chips">
      <span v-for="c in chips" :key="c.key" class="code-stream-chip">
        <UIcon
          :name="c.done ? 'i-lucide-check' : 'i-lucide-loader-circle'"
          :class="['size-2.5 shrink-0', c.done ? 'text-success' : 'animate-spin text-primary']"
        />
        <UIcon :name="c.icon" class="size-2.5 shrink-0 opacity-70" />
        <span class="cs-chip-label truncate">{{ c.label }}</span>
      </span>
    </div>

    <CodeStreamView :code="streamedCode" :busy="busy" @lines="lineCount = $event">
      <template #empty>
        <p class="code-stream-idle">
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

/* ── the reasoning pane ── */
.cs-think {
  display: flex;
  min-height: 0;
  flex: 0 0 auto;
  flex-direction: column;
  overflow: hidden;
  border-bottom: 1px solid color-mix(in oklch, var(--ui-border) 55%, transparent);
  background: color-mix(in oklch, var(--ui-primary) 4%, transparent);
}

/* Open beside the code: capped, so the source stays the subject of the stage. */
.cs-think--open {
  flex: 1 1 auto;
  max-height: 55%;
}

/* Open with no code yet: the thought IS the stage, so let it have the room. */
.cs-think--open.cs-think--solo {
  max-height: none;
}

.cs-think-head {
  display: flex;
  width: 100%;
  flex-shrink: 0;
  align-items: center;
  gap: 0.3rem;
  padding: 0.3rem 0.55rem;
  font-size: 9.5px;
  font-weight: 650;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--ui-text-dimmed);
  cursor: pointer;
  transition: color 0.15s;
}

.cs-think-head:hover {
  color: var(--ui-text-muted);
}

.cs-think-title {
  flex-shrink: 0;
}

/* Folded: the last thought trails the label so the pane still says something. */
.cs-think-peek {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 10px;
  font-weight: 450;
  letter-spacing: normal;
  text-transform: none;
  color: var(--ui-text-muted);
  opacity: 0.8;
}

.cs-think-body {
  min-height: 0;
  flex: 1 1 auto;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 0 0.6rem 0.5rem;
  /* Thoughts dissolve into the header as they scroll out, like the code window. */
  mask-image: linear-gradient(to bottom, transparent 0, black 14px);
  -webkit-mask-image: linear-gradient(to bottom, transparent 0, black 14px);
  scrollbar-width: thin;
}

.cs-thought {
  margin: 0;
  padding-block: 0.15rem;
  /* A reading measure even in a maximized widget: prose set to the full width of a
     1200px stage is a wall, not a train of thought. */
  max-width: 68ch;
  font-size: 11px;
  line-height: 1.6;
  overflow-wrap: anywhere;
  color: var(--ui-text-muted);
  opacity: 0.68;
  transition: opacity 0.3s ease, color 0.3s ease;
}

/* Where the model is right now. */
.cs-thought--current {
  color: var(--ui-text-highlighted);
  opacity: 1;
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

/* Wide stage: room for the whole query. Narrow: clip it rather than let one chip
   own the row. */
.cs-chip-label {
  max-width: 7rem;
}

@container code-stream (min-width: 30rem) {
  .cs-chip-label {
    max-width: 16rem;
  }

  .cs-thought {
    font-size: 11.5px;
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

  .cs-thought {
    transition: none;
  }
}
</style>
