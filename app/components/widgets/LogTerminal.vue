<script setup lang="ts">
// Terminal mode for the Logs tab: the widget's console rendered as a real
// terminal, plus a command line scoped to that widget's own ctx.
//
// The level filter from list mode is deliberately absent. A terminal is one
// chronological stream; a filter that hid console lines but kept your commands
// (or hid your commands) would break the model it is imitating. The escape hatch
// is the mode toggle itself, which is exactly why this is a mode and not a
// replacement.
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import type { WidgetLogEntry } from '~/widgets/db'
import { isBalanced } from '~/widgets/terminal/balance'
import {
  hostScrollback,
  isAtBottom,
  mergeScrollback,
  useLogTerminalSession,
  type TerminalKind,
  type TerminalLine
} from '~/composables/widgets/useLogTerminal'
import { useTerminalHistory } from '~/composables/widgets/useTerminalHistory'
import { usePersistedBooleanState } from '~/composables/ui-chrome/usePersistedState'

const props = defineProps<{
  entries: WidgetLogEntry[]
  widgetId: string
  widgetTitle?: string
  versionId?: string | null
  /** Focus the composer on mount. Set only when the user CLICKED into terminal
   *  mode — a persisted preference must not steal focus from the canvas every
   *  time the Logs tab opens. */
  autoFocus?: boolean
}>()

const emit = defineEmits<{ clear: [] }>()

const { t, te } = useI18n()

const crt = usePersistedBooleanState('nexow-widget-log-crt', true)

const session = useLogTerminalSession(props.widgetId)
const history = useTerminalHistory()

const term = ref<{ run: (s: string) => Promise<{ ok: boolean; value: string }>; restart: () => void } | null>(null)
const sandboxReady = ref(false)
const pending = ref(false)
const draft = ref('')
const inputEl = ref<HTMLTextAreaElement | null>(null)
const scroller = ref<HTMLElement | null>(null)

/** ctx keys reported by the live sandbox, so `help` can never go stale. */
const ctxKeys = ref<string[]>([])

const hostLines = computed(() => hostScrollback(props.entries))
const scrollback = computed(() => mergeScrollback(hostLines.value, session.local.value))

/** Rows plus a divider whenever the minute rolls over — cheaper on width than a
 *  per-line clock in a panel that can be 20rem wide. */
const rows = computed(() => {
  const out: Array<{ divider: string } | TerminalLine> = []
  let minute = ''
  for (const line of scrollback.value) {
    const m = new Date(line.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    if (m !== minute) {
      minute = m
      out.push({ divider: m })
    }
    out.push(line)
  }
  return out
})

const GLYPH: Record<TerminalKind, string> = {
  log: '·', warn: '!', error: 'x', input: '$', result: '<', throw: '<', system: '#'
}

function isDivider(r: { divider: string } | TerminalLine): r is { divider: string } {
  return 'divider' in r
}

function fullTime(ts: number): string {
  return new Date(ts).toLocaleTimeString()
}

/** Screen-reader prefix so level is never carried by colour alone. */
function srPrefix(kind: TerminalKind): string {
  if (kind === 'warn') return t('widget.terminal.a11y.warn')
  if (kind === 'error' || kind === 'throw') return t('widget.terminal.a11y.error')
  return ''
}

// Only the answer to what YOU typed is announced. role="log" implies an
// aria-live of polite, which a widget in a render loop would turn into a flood,
// so the region opts out and this sr-only line speaks instead.
const lastAnswer = computed(() => {
  const local = session.local.value
  for (let i = local.length - 1; i >= 0; i--) {
    const l = local[i]!
    if (l.kind === 'result' || l.kind === 'throw' || l.kind === 'system') return l.text
  }
  return ''
})

// --- scrolling --------------------------------------------------------------
let stuck = true
let scrollQueued = false

function onScroll(): void {
  const el = scroller.value
  if (el) stuck = isAtBottom(el.scrollTop, el.scrollHeight, el.clientHeight)
}

// rAF-coalesced: a chatty widget can append many rows per frame, and setting
// scrollTop per row forces a layout each time.
function scrollToEnd(): void {
  if (scrollQueued || !import.meta.client) return
  scrollQueued = true
  requestAnimationFrame(() => {
    scrollQueued = false
    const el = scroller.value
    // Never smooth: it fights the next append and ignores reduced-motion.
    if (el) el.scrollTop = el.scrollHeight
  })
}

// Keyed on the MERGED length, not props.entries — otherwise a locally printed
// result would never scroll into view.
watch(() => scrollback.value.length, () => { if (stuck) scrollToEnd() })

// --- output helpers ---------------------------------------------------------
function print(kind: TerminalKind, text: string, tone?: string): void {
  session.print(kind, text, tone)
}

/** Known ctx surface — documented in i18n under help.ctx.<key>. Live keys from
 *  the sandbox win when present so help never advertises something that isn't
 *  actually in scope; the static list is the fallback before the frame answers. */
const CTX_HELP_KEYS = [
  'mount', 'data', 'embed', 'store', 'theme', 'onThemeChange', 'onResume', 'onPause', 'paused',
  'state', 'setState', 'map', 'user', 'usage', 'room', 'wallet',
  'image', 'video', 'emit', 'on', 'onCleanup'
] as const

function printBlock(key: string, first?: string, rest?: string): void {
  String(t(key)).split('\n').forEach((line, i) => print('system', line, i === 0 ? first : rest))
}

/** The X TERMINAL logo, one synthwave gradient step per row. */
function printBanner(): void {
  String(t('widget.terminal.help.banner')).split('\n')
    .forEach((line, i) => print('system', line, `logo${Math.min(i + 1, 6)}`))
}

/** Split "  name    description" columns so the name can be rendered in colour
 *  while copy still reads the plain text. Continuation lines (deep indent, no
 *  double-space run after the text) return null and render as-is. */
function entryParts(text: string): { pad: string; head: string; gap: string; rest: string } | null {
  const m = /^( {2,})(.+?)( {2,})(.+)$/.exec(text)
  return m ? { pad: m[1]!, head: m[2]!, gap: m[3]!, rest: m[4]! } : null
}

function printHelp(): void {
  printBanner()
  print('system', '')
  printBlock('widget.terminal.help.intro')
  print('system', '')
  printBlock('widget.terminal.help.usage', 'head')
  print('system', '')

  const live = ctxKeys.value
  print('system', t('widget.terminal.help.ctxHeader', {
    keys: live.length ? live.join(', ') : t('widget.terminal.help.ctxPending')
  }), 'head')
  const keys = live.length ? live : [...CTX_HELP_KEYS]
  for (const key of keys) {
    const msg = `widget.terminal.help.ctx.${key}`
    if (te(msg)) printBlock(msg, 'entry', 'entry')
    else print('system', t('widget.terminal.help.ctxOther', { key }), 'entry')
  }

  print('system', '')
  printBlock('widget.terminal.help.examples', 'head', 'code')
  print('system', '')
  printBlock('widget.terminal.help.commands', 'head', 'entry')
  print('system', '')
  printBlock('widget.terminal.help.keys', 'head', 'entry')
}

// --- builtins ---------------------------------------------------------------
const BUILTINS = new Set(['help', 'clear', 'history', 'version', 'reload'])

/** A builtin is a bare word with no JS punctuation, so `help` is a command and
 *  `help()` is JavaScript — a widget global is never shadowed for real code. */
function asBuiltin(src: string): string | null {
  const s = src.trim()
  if (/[()=;{}[\]."'`+\-*/]/.test(s)) return null
  return BUILTINS.has(s) ? s : null
}

function runBuiltin(name: string): void {
  if (name === 'help') return printHelp()
  if (name === 'clear') {
    session.reset()
    emit('clear')
    return
  }
  if (name === 'history') {
    if (!history.items.value.length) return print('system', t('widget.terminal.history.empty'))
    history.items.value.forEach((cmd, i) => print('system', `${i + 1}  ${cmd}`))
    return
  }
  if (name === 'version') {
    print('system', props.versionId
      ? t('widget.terminal.version.line', { id: props.versionId })
      : t('widget.terminal.version.none'))
    return
  }
  if (name === 'reload') {
    print('system', t('widget.terminal.reload.starting'))
    sandboxReady.value = false
    ctxKeys.value = []
    term.value?.restart()
  }
}

// --- running ----------------------------------------------------------------
async function run(): Promise<void> {
  const source = draft.value.trim()
  if (!source) return
  if (pending.value) return print('system', t('widget.terminal.busy'))

  print('input', source)
  draft.value = ''
  nextTick(autoGrow)
  // Typing means you want to see the answer, wherever you had scrolled to.
  stuck = true

  const builtin = asBuiltin(source)
  // Builtins stay out of the ring: they are three keystrokes to retype, and
  // keeping them out means Up walks straight back through real expressions
  // instead of the `help` you typed in between.
  if (!builtin) history.push(source)
  if (builtin) return runBuiltin(builtin)

  if (!term.value || !sandboxReady.value) return print('system', t('widget.terminal.unavailable'))

  pending.value = true
  try {
    const res = await term.value.run(source)
    print(res.ok ? 'result' : 'throw', res.value || 'undefined')
  } catch (err) {
    const reason = (err as { message?: string })?.message ?? String(err)
    print('throw', reason === 'Evaluation timed out'
      ? t('widget.terminal.timeout', { seconds: 30 })
      : t('widget.terminal.failed', { reason }))
  } finally {
    pending.value = false
  }
}

// --- composer ---------------------------------------------------------------
function autoGrow(): void {
  const el = inputEl.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${Math.min(el.scrollHeight, 120)}px`
}

function caretOnFirstLine(el: HTMLTextAreaElement): boolean {
  return !el.value.slice(0, el.selectionStart).includes('\n')
}
function caretOnLastLine(el: HTMLTextAreaElement): boolean {
  return !el.value.slice(el.selectionEnd).includes('\n')
}

function onKeydown(e: KeyboardEvent): void {
  const el = inputEl.value
  if (!el) return

  if (e.key === 'Enter') {
    // Shift is an explicit newline; an unfinished expression keeps waiting so a
    // pasted multi-line object doesn't fire a SyntaxError. Ctrl/Cmd overrides
    // both, for when the balance scanner is wrong (it can't parse regex).
    if (e.ctrlKey || e.metaKey) { e.preventDefault(); void run(); return }
    if (e.shiftKey) return
    if (!isBalanced(draft.value)) return
    e.preventDefault()
    void run()
    return
  }

  if (e.key === 'ArrowUp' && caretOnFirstLine(el)) {
    const prev = history.prev(draft.value)
    if (prev === null) return
    e.preventDefault()
    draft.value = prev
    nextTick(autoGrow)
    return
  }

  if (e.key === 'ArrowDown' && caretOnLastLine(el)) {
    const next = history.next()
    if (next === null) return
    e.preventDefault()
    draft.value = next
    nextTick(autoGrow)
    return
  }

  if (e.key === 'Escape') {
    // Must not bubble: the panel has its own Escape handling.
    e.preventDefault()
    e.stopPropagation()
    draft.value = ''
    history.rewind()
    nextTick(autoGrow)
    return
  }

  if (e.key.toLowerCase() === 'l' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault()
    runBuiltin('clear')
  }
}

/** Clicking empty space focuses the prompt — but never at the cost of a selection. */
function onScreenClick(): void {
  if (import.meta.client && window.getSelection()?.toString()) return
  inputEl.value?.focus({ preventScroll: true })
}

// --- sandbox lifecycle ------------------------------------------------------
function onSandboxLog(e: WidgetLogEntry): void {
  // The repl frame's own console output belongs in this scrollback only. It is
  // never handed to useWidgetLogs, which persists to IndexedDB — terminal output
  // routinely contains balances, positions and query rows.
  print(e.level, e.message)
}

async function onSandboxReady(): Promise<void> {
  sandboxReady.value = true
  print('system', t('widget.terminal.ready'))
  // Ask the live frame what ctx actually holds, so `help` cannot drift as the
  // sandbox surface grows.
  try {
    const res = await term.value?.run('Object.keys(ctx).join(",")')
    if (res?.ok) ctxKeys.value = res.value.replace(/^"|"$/g, '').split(',').filter(Boolean)
  } catch { /* help falls back to omitting the ctx line */ }
}

// A code change must NOT silently restart the sandbox: that would wipe whatever
// state the session built up. Say so and let the user decide.
watch(() => props.versionId, (next, prev) => {
  if (next && prev && next !== prev) print('system', t('widget.terminal.versionChanged'))
})

onMounted(() => {
  if (session.claimGreeting()) {
    printBanner()
    print('system', t('widget.terminal.boot', { widget: props.widgetTitle || props.widgetId }))
    print('system', t('widget.terminal.bootHint'))
  }
  print('system', t('widget.terminal.starting'))
  if (props.autoFocus) nextTick(() => inputEl.value?.focus({ preventScroll: true }))
  scrollToEnd()
})

// --- toolbar actions --------------------------------------------------------
const copied = ref(false)
let copiedTimer: ReturnType<typeof setTimeout> | null = null

function formatLine(l: TerminalLine): string {
  const time = fullTime(l.time)
  if (l.kind === 'input') return `${time} $ ${l.text}`
  if (l.kind === 'result' || l.kind === 'throw') return `${time} < ${l.text}`
  if (l.kind === 'system') return `${time} # ${l.text}`
  return `${time} [${l.kind}] ${l.text}`
}

async function copyAll(): Promise<void> {
  if (!import.meta.client || !scrollback.value.length) return
  try {
    await navigator.clipboard.writeText(scrollback.value.map(formatLine).join('\n'))
    copied.value = true
    if (copiedTimer) clearTimeout(copiedTimer)
    copiedTimer = setTimeout(() => { copied.value = false }, 1600)
  } catch {
    /* clipboard unavailable — lines stay selectable on screen */
  }
}

function clearAll(): void {
  session.reset()
  emit('clear')
}
</script>

<template>
  <div class="log-term dm-surface flex h-full min-h-0 flex-col text-sm" :class="{ 'dm-crt': crt }">
    <!-- Toolbar -->
    <div class="flex shrink-0 items-center gap-1 border-b border-default/70 px-2 py-1">
      <span class="tl-title dm-divider truncate">{{ t('widget.terminal.title') }}</span>
      <div class="ml-auto flex items-center gap-0.5">
        <slot name="toolbar" />
        <UTooltip :text="crt ? t('widget.terminal.crtOn') : t('widget.terminal.crtOff')">
          <UButton
            class="tl-crt-btn"
            size="xs"
            :color="crt ? 'primary' : 'neutral'"
            :variant="crt ? 'soft' : 'ghost'"
            square
            icon="i-lucide-scan-line"
            :aria-label="t('widget.terminal.crt')"
            :aria-pressed="crt"
            @click="crt = !crt"
          />
        </UTooltip>
        <UButton
          size="xs"
          :color="copied ? 'success' : 'neutral'"
          variant="ghost"
          :icon="copied ? 'i-lucide-check' : 'i-lucide-copy'"
          :disabled="!scrollback.length"
          :aria-label="t('widget.logs.copy')"
          @click="copyAll()"
        />
        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          icon="i-lucide-trash-2"
          :disabled="!scrollback.length"
          :aria-label="t('widget.logs.clear')"
          @click="clearAll()"
        />
      </div>
    </div>

    <!-- Scrollback -->
    <div
      ref="scroller"
      role="log"
      aria-live="off"
      :aria-label="t('widget.terminal.region')"
      :aria-busy="pending"
      class="tl-screen dm-scanlines relative min-h-0 flex-1 overflow-auto p-2"
      @scroll.passive="onScroll"
      @click="onScreenClick()"
    >
      <template v-for="(row, i) in rows" :key="isDivider(row) ? `d:${i}` : row.id">
        <p v-if="isDivider(row)" class="dm-divider mt-1 first:mt-0">{{ row.divider }}</p>
        <div v-else class="tl-row" :class="[`tl-row--${row.kind}`, row.tone ? `tl-tone--${row.tone}` : '']" :title="fullTime(row.time)">
          <span class="tl-gutter" aria-hidden="true">{{ row.tone?.startsWith('logo') ? '' : GLYPH[row.kind] }}</span>
          <pre v-if="row.tone === 'entry' && entryParts(row.text)" class="tl-text">{{ entryParts(row.text)!.pad }}<span class="tl-entry-key">{{ entryParts(row.text)!.head }}</span>{{ entryParts(row.text)!.gap }}{{ entryParts(row.text)!.rest }}</pre>
          <pre v-else class="tl-text"><span v-if="srPrefix(row.kind)" class="sr-only">{{ srPrefix(row.kind) }}: </span>{{ row.text }}</pre>
        </div>
      </template>
      <span v-if="pending" class="dm-caret" aria-hidden="true" />
    </div>

    <!-- Announce only what the user asked for; the region above stays silent. -->
    <p class="sr-only" aria-live="polite">{{ lastAnswer }}</p>

    <!-- Composer -->
    <form class="tl-composer" @submit.prevent="run()">
      <span class="tl-prompt dm-glow" aria-hidden="true">$</span>
      <textarea
        ref="inputEl"
        v-model="draft"
        rows="1"
        class="tl-input"
        :placeholder="t('widget.terminal.placeholder')"
        :aria-label="t('widget.terminal.placeholder')"
        aria-describedby="tl-hint"
        autocomplete="off"
        autocapitalize="off"
        autocorrect="off"
        spellcheck="false"
        @input="autoGrow()"
        @keydown="onKeydown"
      />
      <span id="tl-hint" class="sr-only">{{ t('widget.terminal.help.keys') }}</span>
      <UButton
        type="submit"
        size="xs"
        color="primary"
        variant="ghost"
        square
        icon="i-lucide-corner-down-left"
        :disabled="!draft.trim()"
        :aria-label="t('widget.terminal.send')"
      />
    </form>

    <WidgetsTerminal
      ref="term"
      :widget-id="widgetId"
      :title="widgetTitle"
      @log="onSandboxLog"
      @ready="onSandboxReady()"
    />
  </div>
</template>

<style scoped>
/* var(--font-mono) is the real token (emitted by useAppearance). Note that
   OnboardingTerminal.vue reaches for --nexow-font-mono, which is defined nowhere
   in the repo and silently falls back — don't copy that. */
.tl-screen {
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 11px;
  line-height: 1.55;
  cursor: text;
}

.tl-row { display: flex; gap: 6px; }

/* Markers must not come along when you select and copy the screen. */
.tl-gutter { flex: 0 0 1ch; text-align: center; user-select: none; opacity: 0.6; }

.tl-text { margin: 0; min-width: 0; flex: 1; white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; }

.tl-row--log .tl-text { color: var(--ui-text-muted); }
.tl-row--warn .tl-text, .tl-row--warn .tl-gutter { color: var(--ui-warning); }
.tl-row--error .tl-text, .tl-row--error .tl-gutter,
.tl-row--throw .tl-text, .tl-row--throw .tl-gutter { color: var(--ui-error); }
.tl-row--system .tl-text, .tl-row--system .tl-gutter { color: var(--ui-text-dimmed); }

/* Help/boot accents. Declared after the kind rules so a toned system line wins. */
.tl-tone--head .tl-text { color: var(--dm-accent); font-weight: 700; }
.tl-tone--code .tl-text { color: var(--ui-text-highlighted); }
.tl-entry-key { color: var(--ui-info); }

/* The X TERMINAL logo — a fixed synthwave ramp (cyan → indigo → pink), one step
   per row. Deliberately not theme tokens: the retro-neon gradient IS the look,
   and 500-weight hues stay readable on both light and dark surfaces. */
.tl-tone--logo1 .tl-text { color: #06b6d4; }
.tl-tone--logo2 .tl-text { color: #3b82f6; }
.tl-tone--logo3 .tl-text { color: #6366f1; }
.tl-tone--logo4 .tl-text { color: #8b5cf6; }
.tl-tone--logo5 .tl-text { color: #d946ef; }
.tl-tone--logo6 .tl-text { color: #ec4899; }

.dm-crt [class*='tl-tone--logo'] .tl-text,
.dm-crt .tl-tone--head .tl-text {
  text-shadow: 0 0 10px color-mix(in oklch, currentColor 45%, transparent);
}
.tl-row--input .tl-text { color: var(--ui-text-highlighted); font-weight: 600; }
.tl-row--input .tl-gutter { color: var(--dm-accent); opacity: 1; }
.tl-row--result .tl-gutter { color: color-mix(in oklch, var(--dm-accent) 70%, transparent); opacity: 1; }

.dm-crt .tl-row--input .tl-text,
.dm-crt .tl-row--result .tl-text {
  text-shadow: 0 0 8px color-mix(in oklch, var(--dm-accent) 22%, transparent);
}

.tl-composer {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 5px 8px;
  border-top: 1px solid color-mix(in oklch, var(--dm-accent) 20%, var(--ui-border));
  background: color-mix(in oklch, var(--dm-accent) 4%, transparent);
}

.tl-prompt {
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 11px;
  line-height: 1.55;
  color: var(--dm-accent);
  padding-top: 2px;
}

.tl-input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: none;
  resize: none;
  background: transparent;
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 11px;
  line-height: 1.55;
  color: var(--ui-text-highlighted);
  max-height: 120px;
  overflow-y: auto;
  padding-top: 2px;
  field-sizing: content;
}

.tl-input::placeholder { color: var(--ui-text-dimmed); }

/* Resolves against PromptPanel's named container. The send button stays at every
   width: it is the only tap-to-submit affordance on touch. */
@container widget-panel (max-width: 20rem) {
  .tl-title, .tl-crt-btn { display: none; }
  .tl-screen { font-size: 10px; padding: 4px; }
  .tl-composer { padding: 4px 6px; }
  .tl-row { gap: 4px; }
}

/* The blend-mode grille and the glow force the whole scroller to recomposite on
   every appended row. A widget emitting 30 lines a second drags phone GPUs to a
   crawl — same lesson as OnboardingTerminal's mobile block. */
@media (max-width: 640px) {
  .tl-screen::after { display: none; }
  .dm-crt .tl-row--input .tl-text,
  .dm-crt .tl-row--result .tl-text { text-shadow: none; }
}
</style>
