<script setup lang="ts">
// The Copilot chat surface: a GitHub-thread-style timeline of everything the
// assistant does (reasoning, web searches, tool/connection calls, the answer) with a
// futuristic/vintage terminal skin. User turns are bubbles; assistant turns are the
// event timeline (CopilotEventItem). The CRT skin (scanlines/phosphor/type-in) is
// toggled from the panel header; a calm theme-following look is the alternative.
import { pastedImages } from '~/utils/community/pasteImages'
import type { CopilotMessage, CopilotPart } from '~/copilot/copilotTypes'
import { assistantText, mergeCopilotEventsForDisplay } from '~/copilot/copilotTypes'
import type { CopilotReasoningLevel } from '~/composables/copilot/useCopilotPrefs'
import { COPILOT_MODELS, copilotContextLimit } from '~/copilot/copilotContract'
import { COPILOT_COMPACT_AUTO, COPILOT_COMPACT_OFFER, COPILOT_COMPACT_WARN } from '~/copilot/copilotContext'
import { COPILOT_THREAD_MIN, fitCopilotPromptHeight } from '~/copilot/copilotComposer'
import { displayAnswerTokens, formatDuration, formatTokens } from '~/codegen/usage'
import { COPILOT_CHAT_ICON } from '~/composables/ui-chrome/useCopilotPanel'
import { takePendingSkillPrompt } from '~/composables/copilot/useCopilotSkills'
import { notify } from '~/utils/notify'

const copilot = useCopilot()
const { messages, status, pending, isEmpty, isStreaming, model, copilotPrefs, contextTokens, contextRatio, activeId } = copilot
const { toggle, setReasoning, toggleControlsOpen } = useCopilotPrefs()
const { kbdsFor } = useShortcutConfig()
const { copilotCrt, copilotOpen } = useCopilotPanel()
const { t, locale } = useI18n({ useScope: 'global' })

const input = ref('')
const copilotPlaceholders = computed(() => [
  'Analyze market trends for me',
  'Help me optimize my portfolio',
  'What should I trade today?',
  'Explain this market pattern'
])

// Plain ref, not useTemplateRef: the latter throws under mountSuspended in tests.
const composer = ref<{ vanishAndSubmit: () => void } | null>(null)

/** Append one dictated phrase, spaced off whatever is already typed. Appending
 *  rather than replacing is what lets the user dictate, read it back, then
 *  dictate a correction. */
function appendDictated(phrase: string) {
  const current = input.value
  input.value = current && !/\s$/.test(current) ? `${current} ${phrase}` : `${current}${phrase}`
}

// The composer clears itself the moment the vanish starts, so the typed text exists
// nowhere else until send() has appended a bubble for it. A refused send (a turn still
// running in this thread) has to give it back — otherwise the particles are the last
// anyone sees of it. Restored only if the field is still empty: the send is awaited,
// and whatever the user typed in the meantime outranks what we're putting back.
async function onSubmit() {
  const text = input.value
  input.value = ''
  const accepted = await copilot.send(text)
  if (!accepted && !input.value.trim()) input.value = text
}

// The send button goes through the composer so a click dissolves the text the same way
// Ctrl+Enter does. With no text (attachments only) there is nothing to dissolve.
//
// 'error' is a SETTLED state — the previous turn failed and nothing is in flight — so a
// fresh prompt has to go through it. Gating on `=== 'ready'` made the button inert for
// the rest of the conversation after any failed turn: the text stayed in the composer
// and the click did nothing at all. Only an in-flight turn blocks a new send.
function onSubmitClick() {
  if (status.value === 'submitted' || status.value === 'streaming') return
  if (input.value.trim()) composer.value?.vanishAndSubmit()
  else if (pending.value.length) void onSubmit()
}

// In 'error' the submit button is a Retry that re-runs the last turn — right only while
// the composer is empty. With something typed the click is a SEND, and regenerating
// would silently discard what the user just wrote to repeat the previous prompt.
function onReload() {
  if (input.value.trim() || pending.value.length) return
  void copilot.regenerate()
}

const models = computed(() => COPILOT_MODELS.map((m) => ({ label: m.label, value: m.id })))

// Manual attach: a hidden file input driven by the paperclip button.
const fileInput = ref<HTMLInputElement | null>(null)
function pickFiles() {
  fileInput.value?.click()
}
/** A pasted screenshot / copied image is attached like one picked with the paperclip. */
async function onPasteFiles(e: ClipboardEvent) {
  const images = pastedImages(e)
  if (!images.length) return
  e.preventDefault()
  await copilot.attachFiles(images)
}
async function onFilesPicked(e: Event) {
  const el = e.target as HTMLInputElement
  if (el.files?.length) await copilot.attachFiles(el.files)
  el.value = ''
}

const examples = computed(() => [t('copilot.example1'), t('copilot.example2'), t('copilot.example3'), t('copilot.example4')])
// Starting a chat from an example chip sends it directly: the chip keeps focus, so
// leaving the text in the composer strands it behind a Ctrl+Enter nobody can press.
async function useExample(text: string) {
  input.value = text
  await nextTick()
  composer.value?.vanishAndSubmit()
}

// The streaming tail's text event (gets the blinking caret).
const activeEventId = computed(() => {
  if (!isStreaming.value) return ''
  const last = messages.value[messages.value.length - 1]
  if (last?.role !== 'assistant') return ''
  const evs = last.events ?? []
  const lastEv = evs[evs.length - 1]
  if (!lastEv || lastEv.type !== 'text') return ''
  let id = lastEv.id
  for (let i = evs.length - 2; i >= 0; i--) {
    if (evs[i]?.type === 'text') id = evs[i]!.id
    else break
  }
  return id
})

function userText(part: CopilotPart): string {
  return part.type === 'text' ? part.text : ''
}

// A link in the transcript — a source the copilot cited, a URL in its answer —
// opens on the canvas as a website widget, exactly like a link inside a widget
// (useSiteLaunch owns the whole decision, including the ⌘/Ctrl escape to a real
// tab and the "Open links as widgets" setting). Delegated from the scroller so it
// covers the answer markdown and the web-search result rows alike, in the bubble
// phase, so anything nearer the link that handles its own click still wins. This
// panel only ever renders on the canvas route, so there is always a screen to
// open onto.
const siteLaunch = useSiteLaunch()

// ── Auto-scroll: stick to the bottom unless the user has scrolled up ──
const scrollEl = ref<HTMLElement | null>(null)
const stick = ref(true)
const hasNewMessages = ref(false)
function onScroll() {
  const el = scrollEl.value
  if (!el) return
  stick.value = el.scrollHeight - el.scrollTop - el.clientHeight < 80
  if (stick.value) hasNewMessages.value = false
}
function scrollToBottom() {
  const el = scrollEl.value
  if (el) el.scrollTop = el.scrollHeight
  stick.value = true
  hasNewMessages.value = false
}
// A cheap signal that changes on every new message/step/token.
const scrollSignal = computed(() => {
  const last = messages.value[messages.value.length - 1]
  const evs = last?.events ?? []
  const lastEv = evs[evs.length - 1]
  const tail = lastEv && 'text' in lastEv ? (lastEv.text?.length ?? 0) : 0
  return `${messages.value.length}:${evs.length}:${tail}`
})
watch(scrollSignal, () => {
  if (stick.value) nextTick(scrollToBottom)
  else hasNewMessages.value = true
})

onMounted(() => { nextTick(scrollToBottom) })
watch(activeId, () => {
  stick.value = true
  hasNewMessages.value = false
  nextTick(scrollToBottom)
})
function elapsedSince(start?: number) { return Math.max(0, Math.floor((now.value - (start ?? now.value)) / 1000)) }
function activePhase(m: CopilotMessage) {
  if (m.events?.some(e => e.type === 'interrupted')) return t('copilot.stopping')
  const step = [...(m.events ?? [])].reverse().find(e => (e.type === 'tool' || e.type === 'search') && e.status === 'running')
  return step?.type === 'tool' ? step.name : step?.type === 'search' ? t('copilot.searching') : t('copilot.working')
}

// Composer height is the TEXTAREA only. The send row and the controls bar sit
// outside this box on purpose: they used to live inside a 112px overflow-hidden
// flex column with a rows=3 field, which clipped the bottom of the panel
// (attach / model / send / the clock) on any normal window.
const COMPOSER_MIN = 56
const COMPOSER_MAX = 280
const composerHeight = ref(96)
const composerResizing = ref(false)
let resizeStartY = 0
let resizeStartHeight = 0

// PanelStack mounts this tab while the panel is dormant (`content-visibility:
// hidden`, 0×0). Measure from ResizeObserver, never from onMounted — a 0 read
// kept as the height would hide the send row until the next resize.
const rootEl = ref<HTMLElement | null>(null)
const composerEl = ref<HTMLElement | null>(null)
const chromeEl = ref<HTMLElement | null>(null)
const attachEl = ref<HTMLElement | null>(null)
const rootHeight = ref(0)
const tabsHeight = ref(0)
const chromeHeight = ref(0)
let fitObserver: ResizeObserver | null = null

/** pt-3 + pb-3 on the composer shell — offsetHeight skips margin/padding we
 *  still have to reserve or the send row sits one pad below the fold. */
const COMPOSER_PAD_Y = 24

function measureComposerFit() {
  const root = rootEl.value
  if (!root) return
  const room = root.clientHeight
  if (room <= 0) return
  if (rootHeight.value !== room) rootHeight.value = room
  const tabs = root.querySelector<HTMLElement>('.copilot-tabs')
  const nextTabs = tabs?.offsetHeight ?? 0
  if (tabsHeight.value !== nextTabs) tabsHeight.value = nextTabs
  // Measure the send/controls block (and attachments) — never the prompt
  // field. Deriving chrome from composer-minus-prompt fed the cap back into
  // the observer and hung the tab under test.
  const attachH = attachEl.value ? attachEl.value.offsetHeight + 6 : 0
  const footerH = chromeEl.value?.offsetHeight ?? 0
  const nextChrome = attachH + footerH + COMPOSER_PAD_Y
  if (chromeHeight.value !== nextChrome) chromeHeight.value = nextChrome
}

const effectiveComposerHeight = computed(() => fitCopilotPromptHeight({
  room: rootHeight.value,
  tabs: tabsHeight.value,
  chrome: chromeHeight.value,
  wanted: composerHeight.value,
  min: COMPOSER_MIN,
  max: COMPOSER_MAX,
  threadMin: COPILOT_THREAD_MIN
}))

/** Hard ceiling so the composer cannot paint past the column, even if chrome
 *  grows (controls open, attachments wrap, a narrow send row). */
const composerMaxHeight = computed(() => {
  if (rootHeight.value <= 0) return undefined
  return Math.max(0, rootHeight.value - tabsHeight.value)
})

function onComposerResizeMove(e: PointerEvent) {
  composerHeight.value = Math.min(
    COMPOSER_MAX,
    Math.max(COMPOSER_MIN, resizeStartHeight + (resizeStartY - e.clientY))
  )
}

function stopComposerResize() {
  if (!composerResizing.value) return
  composerResizing.value = false
  window.removeEventListener('pointermove', onComposerResizeMove)
  window.removeEventListener('pointerup', stopComposerResize)
  window.removeEventListener('pointercancel', stopComposerResize)
}

function onComposerResizeStart(e: PointerEvent) {
  e.preventDefault()
  resizeStartY = e.clientY
  resizeStartHeight = effectiveComposerHeight.value
  composerResizing.value = true
  window.addEventListener('pointermove', onComposerResizeMove)
  window.addEventListener('pointerup', stopComposerResize)
  window.addEventListener('pointercancel', stopComposerResize)
}

const toolToggles = computed(() => [
  { key: 'connectorsEnabled' as const, icon: 'i-lucide-plug', on: copilotPrefs.value.connectorsEnabled, label: t('copilot.controls.connectors'), hint: t('copilot.controls.connectorsHint'), kbds: kbdsFor('copilot-toggle-connectors') },
  { key: 'widgetsEnabled' as const, icon: 'i-lucide-layout-dashboard', on: copilotPrefs.value.widgetsEnabled, label: t('copilot.controls.widgets'), hint: t('copilot.controls.widgetsHint'), kbds: kbdsFor('copilot-toggle-widgets') },
  { key: 'webSearch' as const, icon: 'i-lucide-globe', on: copilotPrefs.value.webSearch, label: t('copilot.controls.web'), hint: t('copilot.controls.webHint'), kbds: kbdsFor('copilot-toggle-web') },
  { key: 'tradingEnabled' as const, icon: 'i-lucide-trending-up', on: copilotPrefs.value.tradingEnabled, label: t('copilot.controls.trading'), hint: t('copilot.controls.tradingHint'), kbds: kbdsFor('copilot-toggle-trading') },
  { key: 'appEnabled' as const, icon: 'i-lucide-app-window', on: copilotPrefs.value.appEnabled, label: t('copilot.controls.app'), hint: t('copilot.controls.appHint'), kbds: kbdsFor('copilot-toggle-app') }
])

const controlsKbds = computed(() => kbdsFor('copilot-toggle-controls'))
const crtKbds = computed(() => kbdsFor('copilot-toggle-crt'))

const reasoningLevels = computed(() => [
  { value: 'fast' as CopilotReasoningLevel, label: t('copilot.controls.reasoningFast'), hint: t('copilot.controls.reasoningFastHint'), kbds: kbdsFor('copilot-reasoning-fast') },
  { value: 'balanced' as CopilotReasoningLevel, label: t('copilot.controls.reasoningBalanced'), hint: t('copilot.controls.reasoningBalancedHint'), kbds: kbdsFor('copilot-reasoning-balanced') },
  { value: 'deep' as CopilotReasoningLevel, label: t('copilot.controls.reasoningDeep'), hint: t('copilot.controls.reasoningDeepHint'), kbds: kbdsFor('copilot-reasoning-deep') }
])

/** The "12.4s · 200 tokens" line under each settled assistant turn — wall-clock
 *  plus the tokens the model WROTE. Input/cache are the prompt (the context ring),
 *  not this line: summing them is how a short reply used to read as "120k tokens".
 *  Keyed by message id; turns still running (and turns from before this accounting
 *  existed) simply have no entry. */
const turnMetaById = computed(() => {
  const out: Record<string, string> = {}
  for (const m of messages.value) {
    if (m.role !== 'assistant' || m.status === 'running') continue
    const tokens = displayAnswerTokens(m.usage, assistantText(m))
    const parts: string[] = []
    if (m.durationMs != null) parts.push(formatDuration(m.durationMs))
    if (tokens > 0) parts.push(t('copilot.tokensUsed', { count: formatTokens(tokens) }))
    if (parts.length) out[m.id] = parts.join(' · ')
  }
  return out
})

// "Report a problem" / "Went well" — the same feedback row widget chat puts under
// every settled assistant turn. Session-only liked state (a reload shows the
// button unchecked again); the server unique constraint keeps a repeat click
// from writing a duplicate.
const reportModalOpen = ref(false)
const reportTarget = ref<CopilotMessage | null>(null)
const likedMessageIds = ref<Set<string>>(new Set())
const likingMessageIds = ref<Set<string>>(new Set())

function userTextBefore(assistantId: string): string {
  const list = messages.value
  const idx = list.findIndex((m) => m.id === assistantId)
  if (idx < 0) return ''
  for (let i = idx - 1; i >= 0; i--) {
    const m = list[i]
    if (m?.role === 'user') {
      return (m.parts ?? [])
        .filter((p): p is Extract<CopilotPart, { type: 'text' }> => p.type === 'text')
        .map((p) => p.text)
        .join('\n')
        .trim()
    }
  }
  return ''
}

function thinkingText(m: CopilotMessage): string {
  return (m.events ?? [])
    .filter((e): e is Extract<NonNullable<CopilotMessage['events']>[number], { type: 'thinking' }> => e.type === 'thinking')
    .map((e) => e.text)
    .join('\n')
    .trim()
}

/** Compact timeline for the report's debug blob — titles + status, not full tool I/O. */
function eventsSummary(m: CopilotMessage): string {
  const lines: string[] = []
  for (const e of m.events ?? []) {
    if (e.type === 'tool') lines.push(`[tool ${e.status}] ${e.title}`)
    else if (e.type === 'search') lines.push(`[search ${e.status}] ${e.query ?? ''}`.trim())
    else if (e.type === 'refusal') lines.push('[refusal]')
    else if (e.type === 'error') lines.push(`[error] ${e.message}`)
    else if (e.type === 'interrupted') lines.push('[interrupted]')
    else if (e.type === 'auth_gate') lines.push('[auth_gate]')
  }
  return lines.join('\n')
}

const reportPrompt = computed(() => (reportTarget.value ? userTextBefore(reportTarget.value.id) : ''))
const reportResponse = computed(() => (reportTarget.value ? assistantText(reportTarget.value) : ''))
const reportThinking = computed(() => (reportTarget.value ? thinkingText(reportTarget.value) : ''))
const reportEvents = computed(() => (reportTarget.value ? eventsSummary(reportTarget.value) : ''))

function openReportModal(m: CopilotMessage) {
  reportTarget.value = m
  reportModalOpen.value = true
}

async function likeTurn(m: CopilotMessage) {
  const conversationId = activeId.value
  if (!conversationId || likedMessageIds.value.has(m.id) || likingMessageIds.value.has(m.id)) return
  likingMessageIds.value = new Set(likingMessageIds.value).add(m.id)
  try {
    await $fetch<unknown>('/api/copilot/like', {
      method: 'POST',
      body: { conversationId, messageId: m.id }
    })
    likedMessageIds.value = new Set(likedMessageIds.value).add(m.id)
  } catch (err) {
    notify({
      level: 'error',
      title: t('copilot.like.failed'),
      description: err instanceof Error ? err.message : String(err)
    })
  } finally {
    const next = new Set(likingMessageIds.value)
    next.delete(m.id)
    likingMessageIds.value = next
  }
}

const CONTEXT_RING_R = 8
const CONTEXT_RING_C = 2 * Math.PI * CONTEXT_RING_R

const contextLimit = computed(() => copilotContextLimit(model.value))
const contextRingDash = computed(() => {
  const filled = CONTEXT_RING_C * contextRatio.value
  return `${filled} ${CONTEXT_RING_C - filled}`
})
// Amber once the Compact button appears, red once the next send folds the thread by
// itself — the ring is the only warning either is coming.
const contextRingTone = computed(() =>
  contextRatio.value >= COPILOT_COMPACT_AUTO
    ? 'is-critical'
    : contextRatio.value >= COPILOT_COMPACT_WARN
      ? 'is-warning'
      : ''
)

// The ring reads as a number, not a letter: how full the request is, which is the one
// thing the badge exists to say. The reasoning dial it used to show is still in the
// tooltip and is a pressed pill in the panel below.
const contextPct = computed(() => Math.round(contextRatio.value * 100))
const contextLevelLabel = computed(() =>
  reasoningLevels.value.find((l) => l.value === copilotPrefs.value.reasoningLevel)?.label ?? copilotPrefs.value.reasoningLevel
)
const contextBadgeTip = computed(() =>
  t('copilot.controls.contextTip', {
    level: contextLevelLabel.value,
    used: formatTokens(contextTokens.value),
    limit: formatTokens(contextLimit.value),
    pct: Math.round(contextRatio.value * 100)
  })
)

// Compaction is offered from the moment it would help. The controls panel keeps it
// available at any fill (wanting a shorter thread early is legitimate); the composer row
// only surfaces it once the thread is actually large enough to be worth folding.
const canCompact = computed(() => messages.value.length > 5)
const showCompactButton = computed(() => canCompact.value && contextRatio.value >= COPILOT_COMPACT_OFFER)
const compacting = ref(false)

async function onCompact() {
  if (compacting.value || isStreaming.value) return
  compacting.value = true
  try {
    await copilot.compactContext()
  } finally {
    compacting.value = false
  }
}

const compactTip = computed(() => `${t('copilot.controls.compact')} — ${t('copilot.controls.compactHint')}`)

// Which summary cards have their text expanded (collapsed by default — the point of
// compacting is not to re-read it).
const openSummaryIds = ref(new Set<string>())
function toggleSummary(id: string) {
  const next = new Set(openSummaryIds.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  openSummaryIds.value = next
}

function beforeControlsEnter(el: Element) {
  const node = el as HTMLElement
  node.style.height = '0'
  node.style.opacity = '0'
}

function controlsEnter(el: Element) {
  const node = el as HTMLElement
  node.style.height = `${node.scrollHeight}px`
  node.style.opacity = '1'
}

function afterControlsEnter(el: Element) {
  const node = el as HTMLElement
  node.style.height = 'auto'
}

function beforeControlsLeave(el: Element) {
  const node = el as HTMLElement
  node.style.height = `${node.scrollHeight}px`
  node.style.opacity = '1'
}

function controlsLeave(el: Element) {
  const node = el as HTMLElement
  requestAnimationFrame(() => {
    node.style.height = '0'
    node.style.opacity = '0'
  })
}

const now = ref(Date.now())
let clockTimer: ReturnType<typeof setInterval> | undefined

// The clock only feeds a readout in the composer header, so it ticks only while the
// panel is actually OPEN. This tab is mounted from boot — PanelStack keeps every panel
// mounted for the session and warms Copilot second — so an unconditional 1 Hz timer
// re-rendered the whole chat tab every second for users who never opened it.
// As the /copilot page (usePanelPage) the tab is on screen whatever the panel flag says.
const copilotPage = usePanelPage()
watch(() => copilotPage.page || copilotOpen.value, (open) => {
  if (clockTimer) { clearInterval(clockTimer); clockTimer = undefined }
  if (!open) return
  now.value = Date.now()
  clockTimer = setInterval(() => { now.value = Date.now() }, 1000)
}, { immediate: true })

onMounted(() => {
  // A skill picked from the Skills tab hands its prompt here — this tab remounts
  // fresh every time copilotTab switches back to 'chat' (keyed Transition in
  // CopilotPanel.vue), so reading it on mount is enough; no watcher needed.
  const prefill = takePendingSkillPrompt()
  if (prefill) input.value = prefill
  if (typeof ResizeObserver === 'undefined') return
  fitObserver = new ResizeObserver(measureComposerFit)
  if (rootEl.value) fitObserver.observe(rootEl.value)
  if (chromeEl.value) fitObserver.observe(chromeEl.value)
  watch(() => pending.value.length, async () => {
    await nextTick()
    if (fitObserver && attachEl.value) fitObserver.observe(attachEl.value)
    measureComposerFit()
  })
})

onBeforeUnmount(() => {
  if (clockTimer) clearInterval(clockTimer)
  stopComposerResize()
  fitObserver?.disconnect()
  fitObserver = null
})

// Built once per locale, not once per tick: constructing an Intl.DateTimeFormat is the
// expensive half (locale negotiation), and this ran every second forever.
const clockFormat = computed(() => new Intl.DateTimeFormat(locale.value, {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit'
}))
const localClock = computed(() => clockFormat.value.format(now.value))

const localClockIso = computed(() => new Date(now.value).toISOString())
</script>

<template>
  <div ref="rootEl" class="copilot-chat flex h-full min-h-0 min-w-0 flex-col overflow-hidden" :class="{ 'copilot-crt': copilotCrt }">
    <CopilotThreadTabs />

    <div
      ref="scrollEl"
      class="copilot-scroll relative min-h-0 flex-1 overflow-y-auto py-3"
      :class="copilotPage.page ? 'copilot-page-measure' : 'px-3'"
      @scroll="onScroll"
      @click="siteLaunch.onLinkClick"
      @auxclick="siteLaunch.onLinkClick"
    >
      <!-- Empty state -->
      <div v-if="isEmpty" class="flex h-full flex-col items-center justify-center gap-3 px-4 text-center">
        <div class="flex size-12 items-center justify-center rounded-full bg-primary/10">
          <UIcon :name="COPILOT_CHAT_ICON" class="copilot-glow size-6 text-primary" />
        </div>
        <div class="space-y-1">
          <p class="text-sm font-semibold text-highlighted">{{ $t('copilot.emptyTitle') }}</p>
          <p class="text-xs text-muted">{{ $t('copilot.emptyBody') }}</p>
        </div>
        <CommonChoiceOptions
          class="w-full max-w-xs text-left"
          variant="example"
          :options="examples"
          :label="$t('copilot.tryOne')"
          icon="i-lucide-sparkles"
          @select="useExample"
        />
      </div>

      <!-- Transcript -->
      <div v-else class="space-y-3">
        <p v-if="copilotCrt" class="copilot-boot font-mono text-[10px] text-dimmed">{{ $t('copilot.boot') }}</p>

        <template v-for="m in messages" :key="m.id">
          <!-- Compacted history: what stands in for the turns above it. Deliberately
               visible — the earlier detail is genuinely gone from the model's view, and
               a thread that silently forgot would look like a broken one. -->
          <div v-if="m.summary" class="copilot-compacted rounded-md border border-default bg-elevated/40 px-2 py-1.5 text-xs text-muted">
            <div class="flex items-start gap-1.5">
              <UIcon name="i-lucide-fold-vertical" class="mt-0.5 size-3.5 shrink-0" />
              <div class="min-w-0 flex-1">
                <p>
                  {{ $t('copilot.compacted', { count: m.summary.droppedMessages }) }}
                  <span class="font-mono text-[10px] tabular-nums text-dimmed">
                    {{ formatTokens(m.summary.tokensBefore) }} → {{ formatTokens(m.summary.tokensAfter) }}
                  </span>
                </p>
                <button
                  type="button"
                  class="mt-1 inline-flex items-center gap-1 text-[10px] font-medium text-dimmed transition-colors hover:text-muted"
                  @click="toggleSummary(m.id)"
                >
                  <span>{{ $t('copilot.compactedShow') }}</span>
                  <UIcon :name="openSummaryIds.has(m.id) ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'" class="size-3" />
                </button>
                <p
                  v-if="openSummaryIds.has(m.id)"
                  class="mt-1 whitespace-pre-wrap break-words text-[11px] leading-relaxed text-dimmed"
                >{{ m.summary.text }}</p>
              </div>
            </div>
          </div>

          <!-- User turn -->
          <div v-else-if="m.role === 'user'" class="flex justify-end">
            <div class="max-w-[85%] space-y-1.5">
              <div v-for="(part, i) in (m.parts ?? [])" :key="i">
                <CopilotAttachment v-if="part.type === 'attachment'" :attachment="part.attachment" variant="card" />
                <div v-else class="rounded-lg bg-primary/10 px-3 py-2 text-sm whitespace-pre-wrap text-highlighted">{{ userText(part) }}</div>
              </div>
              <!-- Said to Kwami out loud: the text above is the transcript. -->
              <p v-if="m.via === 'voice'" class="flex items-center justify-end gap-1 text-[10px] text-dimmed">
                <UIcon name="i-lucide-mic" class="size-3" />{{ t('copilot.spoken') }}
              </p>
            </div>
          </div>

          <!-- Assistant turn: the timeline -->
          <div v-else class="copilot-turn">
            <div class="mb-1 flex items-center gap-1.5">
              <UIcon :name="COPILOT_CHAT_ICON" class="copilot-glow size-3.5 text-primary" />
              <span class="font-mono text-[10px] uppercase tracking-wide text-dimmed">{{ $t('copilot.title') }}</span>
            </div>
            <div>
              <CopilotEventItem
                v-for="ev in mergeCopilotEventsForDisplay(m.events ?? [])"
                :key="ev.id"
                :event="ev"
                :active="ev.id === activeEventId"
              />
              <!-- Booting/working placeholder before the first event arrives -->
              <div v-if="m.status === 'running' && !(m.events?.length)" class="flex items-center gap-2 pl-7 text-xs text-muted">
                <UIcon name="i-lucide-loader-2" class="size-3.5 animate-spin text-primary" />
                <span class="font-mono">{{ $t('copilot.working') }}<span class="copilot-caret">▋</span></span>
              </div>
              <div v-if="m.status === 'running'" class="mt-2 flex flex-wrap items-center gap-2 pl-7 text-xs" role="status">
                <span>{{ activePhase(m) }} · {{ elapsedSince(m.createdAt) }}s</span>
                <UButton size="xs" color="error" variant="soft" icon="i-lucide-square" :label="t('copilot.stopRun')" @click="copilot.stop()" />
                <UButton v-if="m.runId" size="xs" variant="ghost" :label="t('copilot.refreshRun')" @click="copilot.refreshRun?.()" />
              </div>
              <div v-else-if="m.status === 'error' || m.events?.some(e => e.type === 'interrupted')" class="mt-2 flex flex-wrap gap-2 pl-7">
                <UButton size="xs" variant="soft" :label="t('copilot.retryRun')" :disabled="isStreaming" @click="copilot.regenerate()" />
                <UButton size="xs" color="error" variant="ghost" :label="t('copilot.removeThread')" @click="activeId && copilot.deleteConversationById(activeId)" />
              </div>
              <!-- A durable server run: the turn outlives this window. Said once the
                   server has acknowledged the run (runId), attached or mirrored. -->
              <p
                v-if="m.status === 'running' && m.runId"
                class="mt-1 flex items-center gap-1.5 pl-7 text-[10px] text-dimmed"
              >
                <UIcon name="i-lucide-cloud-check" class="size-3 shrink-0" />
                <span>{{ $t('copilot.backgroundRun') }}</span>
              </p>
              <!-- What this turn cost, plus a way to say it went well or flag a
                   problem. Shown once the turn has settled — never while still
                   streaming (mirrors widget PromptChat). -->
              <div
                v-if="m.status !== 'running'"
                class="mt-1 flex flex-wrap items-center gap-2 pl-7"
              >
                <p
                  v-if="turnMetaById[m.id]"
                  class="inline-flex items-center gap-1 font-mono text-[10px] tabular-nums text-dimmed"
                >
                  <UIcon name="i-lucide-timer" class="size-3 shrink-0" />
                  {{ turnMetaById[m.id] }}
                </p>
                <button
                  type="button"
                  class="like-turn-btn"
                  :class="{ 'is-liked': likedMessageIds.has(m.id) }"
                  :disabled="likedMessageIds.has(m.id) || likingMessageIds.has(m.id) || !activeId"
                  @click="likeTurn(m)"
                >
                  <UIcon :name="likedMessageIds.has(m.id) ? 'i-lucide-check' : 'i-lucide-thumbs-up'" class="size-3" />
                  {{ likedMessageIds.has(m.id) ? t('copilot.like.sentButton') : t('copilot.like.button') }}
                </button>
                <button
                  type="button"
                  class="report-turn-btn"
                  :disabled="!activeId"
                  @click="openReportModal(m)"
                >
                  <UIcon name="i-lucide-flag" class="size-3" />
                  {{ t('copilot.report.button') }}
                </button>
              </div>
            </div>
          </div>
        </template>
      </div>
    </div>

    <CopilotReportTurnModal
      v-model:open="reportModalOpen"
      :conversation-id="activeId ?? ''"
      :message-id="reportTarget?.id ?? null"
      :prompt="reportPrompt || null"
      :response="reportResponse || null"
      :thinking="reportThinking || null"
      :events="reportEvents || null"
    />

    <!-- Kwami's voice session, while one is live (talk from here or the Kwami tab). -->
    <KwamiVoiceBar class="mx-3 shrink-0" />

    <div v-if="!stick" class="flex justify-center py-1">
      <button type="button" class="inline-flex items-center gap-1 rounded-full bg-primary/10 px-3 py-1 text-xs font-medium text-primary" @click="scrollToBottom()" data-testid="copilot-jump-latest">
        <UIcon name="i-lucide-arrow-down" class="size-3" />
        {{ hasNewMessages ? t('copilot.newMessagesBelow') : t('copilot.latestMessages') }}
      </button>
    </div>
    <!-- Composer — drag the top edge to resize the prompt field. The send row
         and controls stay outside the height box so they cannot be clipped.
         max-height + overflow-y-auto is the last word on a short/narrow panel
         (open controls, wrapped attachments): the column never paints past the fold. -->
    <div
      ref="composerEl"
      class="group/composer relative min-h-0 min-w-0 shrink-0 overflow-y-auto border-t border-default pb-3 pt-3"
      :class="copilotPage.page ? 'copilot-page-measure' : 'px-3'"
      :style="composerMaxHeight != null ? { maxHeight: `${composerMaxHeight}px` } : undefined"
    >
      <div
        class="absolute inset-x-3 top-0 z-10 flex h-3 cursor-row-resize touch-none items-center justify-center"
        role="separator"
        aria-orientation="horizontal"
        :aria-label="$t('copilot.resizeComposer')"
        @pointerdown="onComposerResizeStart"
      >
        <UIcon
          name="i-lucide-ellipsis"
          class="size-3.5 text-dimmed opacity-0 transition group-hover/composer:opacity-100"
          :class="composerResizing ? 'opacity-100 text-muted' : ''"
        />
      </div>

      <div v-if="pending.length" ref="attachEl" class="mb-1.5 flex shrink-0 flex-wrap gap-1.5">
        <CopilotAttachment
          v-for="att in pending"
          :key="att.id"
          :attachment="att"
          variant="chip"
          removable
          @remove="copilot.removeAttachment(att.id)"
        />
      </div>

      <div
        class="flex min-h-0 flex-col overflow-hidden"
        :style="{ height: `${effectiveComposerHeight}px` }"
      >
        <CommonPlaceholdersAndVanishInput
          ref="composer"
          v-model="input"
          class="h-full min-h-0"
          :placeholders="copilotPlaceholders"
          multiline
          :rows="3"
          @paste="onPasteFiles"
          @vanish="onSubmit"
        />
      </div>
      <div ref="chromeEl">
      <div class="mt-1.5 flex min-w-0 shrink-0 flex-wrap items-center justify-between gap-2">
        <div class="flex min-w-0 items-center gap-1">
          <!-- Dictation, next to the attach button: both are ways to get
               something INTO the turn that isn't typing. -->
          <AccountMessagesEmojiTrigger
            :stickers="false"
            side="top"
            align="start"
            @select="(value) => appendDictated(value)"
          />
          <NativeVoiceButton :disabled="isStreaming" @text="appendDictated" />
          <KwamiTalkButton />
          <UTooltip :text="$t('copilot.attach')">
            <UButton
              icon="i-lucide-paperclip"
              color="neutral"
              variant="ghost"
              size="xs"
              square
              :aria-label="$t('copilot.attach')"
              @click="pickFiles"
            />
          </UTooltip>
          <USelect
            v-model="model"
            :items="models"
            value-key="value"
            variant="ghost"
            size="xs"
            icon="i-lucide-sparkles"
          />
        </div>
        <UChatPromptSubmit
          :status="status"
          color="neutral"
          size="xs"
          :ui="{ base: 'py-0.5 px-1.5 min-h-0' }"
          @click="onSubmitClick"
          @stop="copilot.stop()"
          @reload="onReload"
        >
          <template v-if="status === 'ready'" #leading />
          <span v-if="status === 'ready'" class="flex items-center gap-0.5">
            <UKbd value="ctrl" size="sm" />
            <UKbd value="enter" size="sm" />
          </span>
        </UChatPromptSubmit>
      </div>

      <input
        ref="fileInput"
        type="file"
        class="hidden"
        multiple
        accept="image/*,.json,.csv,.txt,application/json,text/csv,text/plain"
        @change="onFilesPicked"
      >

      <!-- Tool / reasoning controls -->
      <div class="mt-2">
        <div class="controls-bar w-full">
          <button
            type="button"
            class="controls-bar-start"
            :aria-expanded="copilotPrefs.controlsOpen"
            @click="toggleControlsOpen()"
          >
            <UIcon
              name="i-lucide-chevron-down"
              class="controls-chevron size-3.5 shrink-0 text-dimmed"
              :class="{ 'controls-chevron-open': copilotPrefs.controlsOpen }"
            />
            <span>{{ $t('copilot.controls.label') }}</span>
            <span v-if="controlsKbds.length" class="composer-toggle-kbds">
              <UKbd v-for="(k, i) in controlsKbds" :key="i" :value="k" size="sm" />
            </span>
          </button>
          <time
            class="controls-bar-clock font-mono tabular-nums"
            :datetime="localClockIso"
          >{{ localClock }}</time>
          <span class="controls-bar-end">
            <!-- Beside the meter, because it is what the meter is FOR: the number says
                 the thread is getting expensive, and this is the thing to do about it. -->
            <UTooltip v-if="showCompactButton" :text="compactTip">
              <button
                type="button"
                class="context-compact"
                :disabled="compacting || isStreaming"
                :aria-label="$t('copilot.controls.compact')"
                @click="onCompact"
              >
                <UIcon
                  :name="compacting ? 'i-lucide-loader-2' : 'i-lucide-fold-vertical'"
                  class="size-3"
                  :class="{ 'animate-spin': compacting }"
                />
              </button>
            </UTooltip>
            <UTooltip :text="contextBadgeTip">
              <span class="context-badge" :class="contextRingTone" :aria-label="contextBadgeTip">
                <svg class="context-badge-ring" viewBox="0 0 20 20" aria-hidden="true">
                  <circle
                    class="context-badge-track"
                    cx="10"
                    cy="10"
                    :r="CONTEXT_RING_R"
                    fill="none"
                    stroke-width="2"
                  />
                  <circle
                    class="context-badge-fill"
                    cx="10"
                    cy="10"
                    :r="CONTEXT_RING_R"
                    fill="none"
                    stroke-width="2"
                    stroke-linecap="round"
                    :stroke-dasharray="contextRingDash"
                    transform="rotate(-90 10 10)"
                  />
                </svg>
                <span class="context-badge-level font-mono tabular-nums">{{ contextPct }}</span>
              </span>
            </UTooltip>
          </span>
        </div>

        <Transition
          name="controls-panel"
          @before-enter="beforeControlsEnter"
          @enter="controlsEnter"
          @after-enter="afterControlsEnter"
          @before-leave="beforeControlsLeave"
          @leave="controlsLeave"
        >
          <div v-if="copilotPrefs.controlsOpen" class="controls-panel flex flex-col gap-2 pt-1.5">
            <div class="flex flex-wrap items-center gap-1.5">
              <UTooltip
                v-for="b in toolToggles"
                :key="b.key"
                :text="`${b.label} — ${b.hint}`"
                :kbds="b.kbds"
              >
                <button
                  type="button"
                  class="composer-toggle"
                  :class="{ 'composer-toggle-on': b.on }"
                  :disabled="b.key === 'tradingEnabled' && !copilotPrefs.connectorsEnabled"
                  :aria-pressed="b.on"
                  :aria-label="b.label"
                  @click="toggle(b.key)"
                >
                  <UIcon :name="b.icon" class="size-3.5" />
                  <span class="composer-toggle-label">{{ b.label }}</span>
                  <span v-if="b.kbds.length" class="composer-toggle-kbds">
                    <UKbd v-for="(k, i) in b.kbds" :key="i" :value="k" size="sm" />
                  </span>
                </button>
              </UTooltip>
              <UTooltip :text="copilotCrt ? $t('copilot.crtOn') : $t('copilot.crtOff')" :kbds="crtKbds">
                <button
                  type="button"
                  class="composer-toggle"
                  :class="{ 'composer-toggle-on': copilotCrt }"
                  :aria-pressed="copilotCrt"
                  :aria-label="$t('copilot.crtMode')"
                  @click="copilotCrt = !copilotCrt"
                >
                  <UIcon name="i-lucide-scan-line" class="size-3.5" />
                  <span class="composer-toggle-label">{{ $t('copilot.crtMode') }}</span>
                  <span v-if="crtKbds.length" class="composer-toggle-kbds">
                    <UKbd v-for="(k, i) in crtKbds" :key="i" :value="k" size="sm" />
                  </span>
                </button>
              </UTooltip>
            </div>

            <div class="flex flex-wrap items-center gap-x-2 gap-y-1.5">
              <span class="text-[10px] font-medium uppercase tracking-wide text-dimmed">{{ $t('copilot.controls.reasoning') }}</span>
              <UTooltip
                v-for="level in reasoningLevels"
                :key="level.value"
                :text="level.hint"
                :kbds="level.kbds"
              >
                <button
                  type="button"
                  class="composer-toggle"
                  :class="{ 'composer-toggle-on': copilotPrefs.reasoningLevel === level.value }"
                  :aria-pressed="copilotPrefs.reasoningLevel === level.value"
                  :aria-label="level.label"
                  @click="setReasoning(level.value)"
                >
                  {{ level.label }}
                  <span v-if="level.kbds.length" class="composer-toggle-kbds">
                    <UKbd v-for="(k, i) in level.kbds" :key="i" :value="k" size="sm" />
                  </span>
                </button>
              </UTooltip>
            </div>
          </div>
        </Transition>
      </div>
      </div>

      <Teleport to="body">
        <div v-if="composerResizing" class="fixed inset-0 z-[100] cursor-row-resize" />
      </Teleport>
    </div>
  </div>
</template>

<style scoped>
/* Blinking terminal caret (used on the streaming text tail + working line). */
.copilot-caret {
  display: inline-block;
  margin-inline-start: 1px;
  color: var(--ui-primary);
  animation: copilot-blink 1s step-end infinite;
}
@keyframes copilot-blink {
  50% { opacity: 0; }
}

/* Reasoning "…" shimmer while thinking streams. */
:deep(.copilot-shimmer) {
  animation: copilot-pulse 1.2s ease-in-out infinite;
}
@keyframes copilot-pulse {
  0%, 100% { opacity: 0.35; }
  50% { opacity: 1; }
}

/* Node dots animate in as steps appear. */
:deep(.copilot-dot) {
  animation: copilot-pop 0.24s cubic-bezier(0.22, 1, 0.36, 1);
}
@keyframes copilot-pop {
  from { transform: scale(0.4); opacity: 0; }
  to { transform: scale(1); opacity: 1; }
}

/* ── CRT / vintage terminal skin (signature look) ── */
.copilot-crt .copilot-scroll {
  background-image:
    radial-gradient(120% 80% at 50% 0%, color-mix(in oklch, var(--ui-primary) 5%, transparent), transparent 60%);
}
/* Scanline overlay — very subtle, theme-aware, non-interactive. */
.copilot-crt .copilot-scroll::after {
  content: '';
  position: absolute;
  inset: 0;
  pointer-events: none;
  background-image: repeating-linear-gradient(
    to bottom,
    color-mix(in oklch, var(--ui-text) 5%, transparent) 0px,
    color-mix(in oklch, var(--ui-text) 5%, transparent) 1px,
    transparent 1px,
    transparent 3px
  );
  opacity: 0.35;
  mix-blend-mode: overlay;
}
/* Phosphor glow on the accent icons. */
.copilot-crt .copilot-glow {
  filter: drop-shadow(0 0 4px color-mix(in oklch, var(--ui-primary) 55%, transparent));
}
.copilot-crt :deep(.copilot-answer) {
  text-shadow: 0 0 6px color-mix(in oklch, var(--ui-primary) 12%, transparent);
}
.copilot-boot {
  animation: copilot-type 0.5s steps(24) 1;
}
@keyframes copilot-type {
  from { clip-path: inset(0 100% 0 0); }
  to { clip-path: inset(0 0 0 0); }
}

@media (prefers-reduced-motion: reduce) {
  .copilot-caret,
  :deep(.copilot-shimmer),
  :deep(.copilot-dot),
  .copilot-boot {
    animation: none;
  }
  .copilot-caret { opacity: 1; }

  .controls-chevron,
  .controls-panel-enter-active,
  .controls-panel-leave-active {
    transition: none;
  }
}

/* Composer quick-toggle pills (mirrors widget PromptChat) */
.composer-toggle {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  border-radius: 9999px;
  border: 1px solid var(--ui-border);
  background: transparent;
  padding: 0.15rem 0.5rem;
  font-size: 10.5px;
  font-weight: 550;
  color: var(--ui-text-dimmed);
  cursor: pointer;
  transition: color 0.15s, background 0.15s, border-color 0.15s;
}

.composer-toggle:hover {
  color: var(--ui-text-muted);
  border-color: var(--ui-border-accented);
}

.composer-toggle-on {
  border-color: var(--ui-text-highlighted);
  background: var(--ui-text-highlighted);
  color: var(--ui-bg);
}

.composer-toggle-on:hover {
  color: var(--ui-bg);
  border-color: var(--ui-text-highlighted);
}

.controls-bar {
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  width: 100%;
  align-items: center;
  gap: 0.35rem;
  padding: 0.15rem 0.25rem;
  font-size: 10.5px;
  font-weight: 550;
  color: var(--ui-text-dimmed);
}

/* The disclosure itself. It used to be the whole bar, which is why the meter could not
   have a button next to it — nothing clickable nests inside a <button>. */
.controls-bar-start {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  justify-self: start;
  min-width: 0;
  border: none;
  border-radius: 0.375rem;
  background: transparent;
  padding: 0.1rem 0.25rem;
  font: inherit;
  color: inherit;
  cursor: pointer;
  transition: color 0.15s, background 0.15s;
}

.controls-bar-clock {
  justify-self: center;
  font-size: 10px;
  letter-spacing: 0.02em;
  color: var(--ui-text-muted);
  pointer-events: none;
  user-select: none;
}

.controls-bar-end {
  justify-self: end;
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
}

/* The fold, sized to sit level with the meter beside it. */
.context-compact {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.35rem;
  height: 1.35rem;
  border-radius: 9999px;
  border: 1px solid var(--ui-border);
  background: transparent;
  color: var(--ui-text-dimmed);
  cursor: pointer;
  transition: color 0.15s, border-color 0.15s, background 0.15s;
}

.context-compact:hover:not(:disabled) {
  color: var(--ui-text-highlighted);
  border-color: var(--ui-border-accented);
  background: color-mix(in oklch, var(--ui-bg-elevated) 65%, transparent);
}

.context-compact:disabled {
  opacity: 0.45;
  cursor: default;
}

.context-badge {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.35rem;
  height: 1.35rem;
  border-radius: 9999px;
  color: var(--ui-text-muted);
  flex-shrink: 0;
}

.context-badge-ring {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}

.context-badge-track {
  stroke: color-mix(in oklch, var(--ui-text-dimmed) 35%, transparent);
}

.context-badge-fill {
  stroke: var(--ui-primary);
  transition: stroke-dasharray 240ms ease, stroke 240ms ease;
}

/* The ring is the only notice that Compact has appeared, or that the next send will
   fold the thread by itself. */
.context-badge.is-warning .context-badge-fill {
  stroke: var(--ui-warning);
}

.context-badge.is-critical .context-badge-fill {
  stroke: var(--ui-error);
}

.context-badge-level {
  position: relative;
  z-index: 1;
  font-size: 7.5px;
  font-weight: 700;
  line-height: 1;
  letter-spacing: -0.02em;
  color: var(--ui-text-highlighted);
}

.controls-bar-start:hover {
  color: var(--ui-text-muted);
  background: color-mix(in oklch, var(--ui-bg-elevated) 65%, transparent);
}

.controls-chevron {
  transition: transform 220ms cubic-bezier(0.22, 1, 0.36, 1);
}

.controls-chevron-open {
  transform: rotate(180deg);
}

.controls-panel {
  overflow: hidden;
}

.controls-panel-enter-active,
.controls-panel-leave-active {
  transition:
    height 240ms cubic-bezier(0.22, 1, 0.36, 1),
    opacity 180ms ease;
}

.composer-toggle:disabled {
  opacity: 0.45;
  cursor: default;
}

.composer-toggle-kbds {
  display: inline-flex;
  align-items: center;
  gap: 0.1rem;
  margin-inline-start: 0.1rem;
  opacity: 0.6;
}

.composer-toggle-kbds :deep(kbd) {
  min-width: 0;
  padding-inline: 0.2rem;
  font-size: 8px;
  line-height: 1.15;
}

/* "Report a problem" — quiet by default; only reads as a warning affordance on
   hover (mirrors widget PromptChat's report-build-btn). */
.report-turn-btn {
  display: inline-flex;
  align-items: center;
  gap: 0.2rem;
  border-radius: 9999px;
  padding: 0 0.35rem;
  font-size: 10px;
  font-weight: 550;
  color: var(--ui-text-dimmed);
  cursor: pointer;
  transition: color 0.15s;
}

.report-turn-btn:hover:not(:disabled) {
  color: var(--ui-error);
}

.report-turn-btn:disabled {
  opacity: 0.5;
  cursor: default;
}

/* "Went well" — the positive counterpart. */
.like-turn-btn {
  display: inline-flex;
  align-items: center;
  gap: 0.2rem;
  border-radius: 9999px;
  padding: 0 0.35rem;
  font-size: 10px;
  font-weight: 550;
  color: var(--ui-text-dimmed);
  cursor: pointer;
  transition: color 0.15s;
}

.like-turn-btn:hover:not(:disabled) {
  color: var(--ui-primary);
}

.like-turn-btn.is-liked {
  color: var(--ui-primary);
}

.like-turn-btn:disabled {
  cursor: default;
  opacity: 0.7;
}

.like-turn-btn.is-liked:disabled {
  opacity: 1;
}
</style>
