<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useWidgetGeneration } from '~/composables/codegen/useWidgetGeneration'
import { useGenerationStatus } from '~/composables/codegen/useGenerationStatus'
import { highlightCode } from '~/components/code/highlight.client'
import { venueFromDocPath } from '~/codegen/activity'

// The live build stage: while a widget is being written, the composer grows into
// this glass panel and the widget's source lands in it line by line.
//
// It is a WINDOW, not an editor — you can read and select, never type. The real
// editing surface is the Code tab; this exists so a build stops being a spinner
// and becomes the thing it actually is: code arriving.
//
// Three details carry the effect:
//  - each new line MATERIALIZES (blurred + letter-spaced → sharp), the mirror of
//    the composer's vanish-on-send, where text shreds into particles;
//  - the viewport eases toward the bottom every frame instead of jumping, so the
//    view reads as a camera following the writer — until you scroll up, which
//    unpins it and hands control back;
//  - highlighting is Shiki (same themes as the Code tab), throttled and rendered
//    per line so only the tail actually re-paints as the stream grows.
const props = defineProps<{ widgetId: string }>()

const { streamedCode, thinking, docReads, searches } = useWidgetGeneration(props.widgetId)
const { statusLabel, busy } = useGenerationStatus(props.widgetId)

// ---- Highlighting ---------------------------------------------------------
// Re-tokenizing the whole module on every stream chunk would burn the main thread
// for no visible gain (chunks land far faster than a frame). Coalesce to one pass
// per THROTTLE_MS, never overlapping, and always re-run against the latest text.
const THROTTLE_MS = 90
// Past this size the panel stops highlighting and shows plain text: a runaway
// module must not make the tab janky just to look pretty.
const MAX_HIGHLIGHT_CHARS = 60_000

const lines = ref<string[]>([])
/** Index from which lines are new this render — only those animate in. */
const animateFrom = ref(0)

let renderTimer: ReturnType<typeof setTimeout> | null = null
let rendering = false
let dirty = false

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

async function render() {
  const code = streamedCode.value ?? ''
  // Empty buffer = no code yet (or a fresh turn). Bail before highlighting: an
  // empty string still yields one `<span class="line">`, which would render as a
  // phantom line 1 sitting under the "waiting…" state.
  if (!code) {
    animateFrom.value = 0
    lines.value = []
    return
  }
  const previous = lines.value.length
  // Shiki emits one `<span class="line">` per source line, newline-separated, so
  // splitting the inner markup gives exactly the per-line chunks we render.
  const inner = import.meta.client && code.length <= MAX_HIGHLIGHT_CHARS
    ? await highlightCode(code, 'js')
    : escapeHtml(code)
  const next = inner.split('\n')
  animateFrom.value = Math.min(previous, next.length)
  lines.value = next
  await nextTick()
  followBottom()
}

async function tick() {
  if (rendering) {
    dirty = true
    return
  }
  rendering = true
  try {
    await render()
  } finally {
    rendering = false
  }
  if (dirty) {
    dirty = false
    schedule()
  }
}

function schedule() {
  if (renderTimer) return
  renderTimer = setTimeout(() => {
    renderTimer = null
    void tick()
  }, THROTTLE_MS)
}

watch(streamedCode, schedule, { immediate: true })

// A fresh run starts from an empty buffer: reset so the first lines of the NEXT
// build materialize instead of inheriting the previous one's "already seen" mark.
watch(streamedCode, (code) => {
  if (code) return
  lines.value = []
  animateFrom.value = 0
})

// ---- The camera -----------------------------------------------------------
// Eased follow rather than `scrollTop = scrollHeight`: the jump reads as a glitch
// at streaming speed, the lerp reads as motion. Unpins the moment the reader
// scrolls up, and re-pins when they come back to the bottom.
const viewport = ref<HTMLElement | null>(null)
const pinned = ref(true)
const PIN_SLACK = 48
let followRaf: number | null = null

const reducedMotion = computed(
  () => import.meta.client && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
)

function onViewportScroll() {
  const el = viewport.value
  if (!el) return
  pinned.value = el.scrollHeight - el.scrollTop - el.clientHeight < PIN_SLACK
}

function step() {
  followRaf = null
  const el = viewport.value
  if (!el || !pinned.value) return
  const target = el.scrollHeight - el.clientHeight
  const delta = target - el.scrollTop
  if (Math.abs(delta) < 0.6) {
    el.scrollTop = target
    return
  }
  el.scrollTop += delta * 0.24
  followRaf = requestAnimationFrame(step)
}

function followBottom() {
  const el = viewport.value
  if (!el || !pinned.value) return
  if (reducedMotion.value) {
    el.scrollTop = el.scrollHeight
    return
  }
  if (followRaf == null) followRaf = requestAnimationFrame(step)
}

/** Jump back to the tail after scrolling up (the "follow again" affordance). */
function resumeFollow() {
  pinned.value = true
  followBottom()
}

onBeforeUnmount(() => {
  if (renderTimer) clearTimeout(renderTimer)
  if (followRaf != null) cancelAnimationFrame(followRaf)
})

// ---- Pre-code state -------------------------------------------------------
// Before write_widget starts streaming there is nothing to show but intent, so the
// panel holds the reasoning + the references being read instead of an empty box.
const hasCode = computed(() => lines.value.length > 0)
const lineCount = computed(() => lines.value.length)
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

    <!-- The window. Selectable, never editable. -->
    <div
      ref="viewport"
      class="code-stream-viewport"
      tabindex="0"
      @scroll.passive="onViewportScroll"
    >
      <div v-if="hasCode" class="code-stream-code">
        <div
          v-for="(html, i) in lines"
          :key="i"
          class="cs-line"
          :class="[
            i >= animateFrom ? 'cs-line--new' : '',
            busy && i === lines.length - 1 ? 'cs-line--tail' : ''
          ]"
          v-html="html"
        />
      </div>

      <!-- Nothing written yet: the reasoning is the content. -->
      <div v-else class="code-stream-pre">
        <p v-if="thinking" class="whitespace-pre-wrap">{{ thinking }}</p>
        <p v-else class="code-stream-idle">
          <span class="code-stream-dots"><i /><i /><i /></span>
          {{ $t('widget.stream.waiting') }}
        </p>
      </div>
    </div>

    <!-- Scrolled up mid-build: one click to rejoin the tail. -->
    <button
      v-if="!pinned && hasCode"
      type="button"
      class="code-stream-resume"
      @click="resumeFollow"
    >
      <UIcon name="i-lucide-arrow-down" class="size-3" />
      {{ $t('widget.stream.follow') }}
    </button>

    <!-- The writing beam: a light sweeping the foot of the window while the model
         is still emitting. -->
    <span v-if="busy" class="code-stream-beam" aria-hidden="true" />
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

.code-stream-viewport {
  min-height: 0;
  flex: 1;
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior: contain;
  padding: 0.4rem 0.55rem 0.9rem;
  /* Lines dissolve into the top edge as they scroll out — the window keeps its
     glass reading instead of ending in a hard cut. */
  mask-image: linear-gradient(to bottom, transparent 0, black 18px);
  -webkit-mask-image: linear-gradient(to bottom, transparent 0, black 18px);
}

.code-stream-viewport:focus-visible {
  outline: none;
}

.code-stream-code {
  counter-reset: cs-line;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 10.5px;
  line-height: 1.55;
  /* Read + copy, never edit. */
  user-select: text;
  cursor: default;
}

.cs-line {
  counter-increment: cs-line;
  position: relative;
  min-height: 1.55em;
  padding-left: 2.5rem;
  white-space: pre-wrap;
  overflow-wrap: break-word;
  color: var(--ui-text-muted);
}

.cs-line::before {
  content: counter(cs-line);
  position: absolute;
  left: 0;
  width: 2rem;
  text-align: right;
  color: var(--ui-text-dimmed);
  opacity: 0.45;
  user-select: none;
}

/* The reverse-vanish: a line arrives scattered and blurred, then condenses. */
.cs-line--new {
  animation: cs-materialize 0.4s cubic-bezier(0.22, 1, 0.36, 1) both;
}

@keyframes cs-materialize {
  0% {
    opacity: 0;
    filter: blur(5px);
    letter-spacing: 0.24em;
    transform: translateX(-8px);
  }
  60% {
    opacity: 1;
    filter: blur(1px);
    letter-spacing: 0.03em;
    transform: none;
  }
  100% {
    opacity: 1;
    filter: blur(0);
    letter-spacing: normal;
    transform: none;
  }
}

/* Writing caret, parked at the end of the newest line. */
.cs-line--tail::after {
  content: '';
  display: inline-block;
  width: 6px;
  height: 0.95em;
  margin-left: 2px;
  vertical-align: text-bottom;
  border-radius: 1px;
  background: var(--ui-primary);
  animation: cs-caret 1s steps(2, start) infinite;
}

@keyframes cs-caret {
  to {
    opacity: 0;
  }
}

.code-stream-pre {
  padding: 0.15rem 0.1rem;
  font-size: 11px;
  line-height: 1.6;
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

.code-stream-resume {
  position: absolute;
  bottom: 0.5rem;
  left: 50%;
  z-index: 2;
  display: inline-flex;
  transform: translateX(-50%);
  align-items: center;
  gap: 0.25rem;
  border-radius: 9999px;
  border: 1px solid color-mix(in oklch, var(--ui-primary) 45%, transparent);
  background: color-mix(in oklch, var(--ui-bg-elevated) 92%, transparent);
  padding: 0.1rem 0.5rem;
  font-size: 10px;
  font-weight: 600;
  color: var(--ui-primary);
  cursor: pointer;
  box-shadow: 0 4px 14px -6px rgb(0 0 0 / 0.4);
}

/* A light travelling along the foot of the window while the model is writing. */
.code-stream-beam {
  position: absolute;
  inset-inline: 0;
  bottom: 0;
  height: 1px;
  background: linear-gradient(
    90deg,
    transparent,
    color-mix(in oklch, var(--ui-primary) 85%, transparent),
    transparent
  );
  background-size: 42% 100%;
  background-repeat: no-repeat;
  animation: cs-beam 2.1s ease-in-out infinite;
}

@keyframes cs-beam {
  0% {
    background-position: -45% 0;
  }
  100% {
    background-position: 145% 0;
  }
}

@media (prefers-reduced-motion: reduce) {
  .code-stream,
  .cs-line--new,
  .cs-line--tail::after,
  .code-stream-dots i,
  .code-stream-beam {
    animation: none;
  }

  .code-stream-beam {
    background-position: 50% 0;
    opacity: 0.5;
  }
}
</style>
