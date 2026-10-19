<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { streamHighlighter } from '~/components/code/highlight.client'

// The code window: source arriving line by line, highlighted, with a camera that
// follows the writer. This is the shared engine behind the widget build stage
// (WidgetsCodeStream) and the Copilot's build step (CopilotBuildStream) — both
// wrap it in their own chrome; neither re-implements the streaming behaviour.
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
//  - highlighting is Shiki (same themes as the Code tab), throttled, and
//    incremental: finished lines are tokenized once (see streamHighlighter), so a
//    pass costs the new text, not the whole module.
const props = withDefaults(
  defineProps<{
    /** The source so far. Growing it appends lines; clearing it resets the window. */
    code: string
    /** True while the writer is still emitting (drives the caret + the beam). */
    busy?: boolean
    /** Shiki language id. */
    language?: string
    /** Cap for a window that sizes to its content (a chat card): any CSS length.
     *  Omit inside a definite-height parent (the build stage), where the window
     *  simply fills the space it is given. */
    maxHeight?: string
  }>(),
  { busy: false, language: 'js' }
)

const emit = defineEmits<{ lines: [count: number] }>()

// ---- Highlighting ---------------------------------------------------------
// Chunks land far faster than a frame. Coalesce to one pass per THROTTLE_MS, never
// overlapping, and always re-run against the latest text.
const THROTTLE_MS = 90
// Past this size the panel stops highlighting and shows plain text: a runaway
// module must not make the tab janky just to look pretty.
const MAX_HIGHLIGHT_CHARS = 60_000

const lines = ref<string[]>([])
/** Index from which lines are new this render — only those animate in. */
const animateFrom = ref(0)

let renderTimer: ReturnType<typeof setTimeout> | null = null
// One incremental highlighter per window, rebuilt when the language changes (a new
// file being written); it restarts by itself whenever the code is not an extension.
let highlighter = streamHighlighter(props.language)
let highlighterLang = props.language
let rendering = false
let dirty = false

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

async function render() {
  // A throttled pass is scheduled on a bare timer, so it can still fire after this
  // component (or the whole environment, under a test teardown) has gone away.
  // Nothing below has anyone to reject to, so bail rather than throw into the void.
  if (!alive) return
  const code = props.code ?? ''
  // Empty buffer = no code yet (or a fresh turn). Bail before highlighting: an
  // empty string still yields one `<span class="line">`, which would render as a
  // phantom line 1 sitting under the "waiting…" state.
  if (!code) {
    animateFrom.value = 0
    lines.value = []
    emit('lines', 0)
    return
  }
  const previous = lines.value.length
  if (highlighterLang !== props.language) {
    highlighter = streamHighlighter(props.language)
    highlighterLang = props.language
  }
  const next = import.meta.client && code.length <= MAX_HIGHLIGHT_CHARS
    ? await highlighter(code)
    : escapeHtml(code).split('\n')
  animateFrom.value = Math.min(previous, next.length)
  lines.value = next
  emit('lines', next.length)
  await nextTick()
  if (alive) followBottom()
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

watch(() => props.code, schedule, { immediate: true })

// A fresh run starts from an empty buffer: reset so the first lines of the NEXT
// build materialize instead of inheriting the previous one's "already seen" mark.
watch(() => props.code, (code) => {
  if (code) return
  lines.value = []
  animateFrom.value = 0
  pinned.value = true
  lastScrollTop = 0
})

// ---- The camera -----------------------------------------------------------
// Eased follow rather than `scrollTop = scrollHeight`: the jump reads as a glitch
// at streaming speed, the lerp reads as motion. Unpins the moment the reader
// scrolls up, and re-pins when they come back to the bottom.
const viewport = ref<HTMLElement | null>(null)
const pinned = ref(true)
const PIN_SLACK = 48
let followRaf: number | null = null
/** Tracks the last scroll position so only upward movement unpins — the eased
 *  follow also fires scroll events while catching up and must not hand control
 *  back mid-animation. */
let lastScrollTop = 0
/** False once unmounted — see render(). */
let alive = true

/** rAF is absent outside a browser frame loop (SSR, and a test whose environment
 *  has already been torn down when a late throttle tick lands). The camera then
 *  degrades to the same instant jump reduced-motion asks for, instead of throwing. */
const canAnimate = () => typeof requestAnimationFrame === 'function'

const reducedMotion = computed(
  () => import.meta.client && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
)

function onViewportScroll() {
  const el = viewport.value
  if (!el) return
  const scrollTop = el.scrollTop
  const atBottom = el.scrollHeight - scrollTop - el.clientHeight < PIN_SLACK
  // Only upward movement is the reader taking control. Content growing beneath a
  // pinned tail also moves the bottom away for a frame — that must not unpin.
  if (scrollTop < lastScrollTop - 1) pinned.value = false
  else if (atBottom) pinned.value = true
  lastScrollTop = scrollTop
}

function step() {
  followRaf = null
  const el = viewport.value
  if (!el || !pinned.value || !alive) return
  const target = el.scrollHeight - el.clientHeight
  const delta = target - el.scrollTop
  if (Math.abs(delta) < 0.6) {
    el.scrollTop = target
    lastScrollTop = el.scrollTop
    return
  }
  const before = el.scrollTop
  el.scrollTop += delta * 0.24
  lastScrollTop = el.scrollTop
  // Some hosts (jsdom, a zero-height scrollport) ignore scrollTop writes — snap
  // rather than spin rAF forever.
  if (el.scrollTop === before) {
    el.scrollTop = target
    lastScrollTop = el.scrollTop
    return
  }
  followRaf = requestAnimationFrame(step)
}

function followBottom() {
  const el = viewport.value
  if (!el || !pinned.value) return
  const target = el.scrollHeight - el.clientHeight
  if (reducedMotion.value || !canAnimate()) {
    el.scrollTop = target
    lastScrollTop = el.scrollTop
    return
  }
  if (followRaf == null) followRaf = requestAnimationFrame(step)
}

/** Jump back to the tail after scrolling up (the "follow again" affordance). */
function resumeFollow() {
  pinned.value = true
  lastScrollTop = viewport.value?.scrollTop ?? 0
  followBottom()
}

onBeforeUnmount(() => {
  alive = false
  if (renderTimer) clearTimeout(renderTimer)
  if (followRaf != null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(followRaf)
})

const hasCode = computed(() => lines.value.length > 0)

defineExpose({ lineCount: computed(() => lines.value.length), resumeFollow })
</script>

<template>
  <div class="code-stream-view">
    <!-- The window. Selectable, never editable. -->
    <div
      ref="viewport"
      class="code-stream-viewport"
      :style="maxHeight ? { maxHeight } : undefined"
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

      <!-- Nothing written yet: whatever the host wants to hold the space with. -->
      <div v-else class="code-stream-pre">
        <slot name="empty" />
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
/* `flex: 1 1 auto` — not `flex: 1` — so the same window works in both hosts: it
   fills the leftover space of a definite-height column (the build stage) and
   sizes to its content inside an auto-height card (a chat step), where a zero
   flex-basis would have collapsed it to nothing. */
.code-stream-view {
  position: relative;
  display: flex;
  min-height: 0;
  flex: 1 1 auto;
  flex-direction: column;
  overflow: hidden;
}

/* `1 1 auto`, like the root and for the same reason: a zero flex-basis makes the
   viewport's hypothetical size 0, which an auto-height parent (the chat card)
   then adopts as the whole window's height — a scroller with nothing visible in
   it. With `auto` it sizes to the code, grows to fill a definite-height parent,
   and shrinks (min-height: 0) rather than pushing one out. */
.code-stream-viewport {
  min-height: 0;
  flex: 1 1 auto;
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
  .cs-line--new,
  .cs-line--tail::after,
  .code-stream-beam {
    animation: none;
  }

  .code-stream-beam {
    background-position: 50% 0;
    opacity: 0.5;
  }
}
</style>
