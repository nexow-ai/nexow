<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { ContextMenuItem } from '@nuxt/ui'
import type { WidgetChatAction, WidgetChatMessage } from '~/widgets/db'
import type { TokenUsage } from '~/codegen/usage'
import { displayAnswerTokens, formatDuration, formatTokens } from '~/codegen/usage'
import { CONTEXT_COMPACT_AUTO, CONTEXT_COMPACT_OFFER, CONTEXT_COMPACT_WARN } from '~/codegen/aiContext'
import { isDefaultWidgetTitle } from '~/composables/widgets/useDashboards'
import { useWidgetChat } from '~/composables/widgets/useWidgetChat'
import { useWidgetChatPrefs } from '~/composables/widgets/useWidgetChatPrefs'
import {
  ATTACHMENT_ACCEPT,
  useWidgetChatAttachments,
  type AttachmentPicker
} from '~/composables/widgets/useWidgetChatAttachments'
import { useWidgetBuildState } from '~/composables/widgets/useWidgetBuildJobs'
import { useWidgetView } from '~/composables/widgets/useWidgetView'
import { useWidgetVersionPick } from '~/composables/widgets/useWidgetVersionPick'
import { getVenue } from '~/connections/connectionCatalog'
import { findPublicApiByPin, isPublicApiPin, loadPublicApiDirectory } from '~/connections/publicApiDirectory'
import { onStoreChange } from '~/utils/persistence/crossTab'
import { useChatScroll } from '~/composables/community/useChatScroll'

// The conversational widget creator: a turn-based, connection-aware chat scoped to
// ONE widget. The agent asks a short clarifying question when genuinely ambiguous
// (rendered as quick-reply buttons) or builds the widget via its write_widget tool
// (saved as a new git-style version, which flips the box to the running widget). The
// live "what it's doing" feed (thinking / reading docs) shows inside the pending
// reply bubble, so a build never looks frozen. Thread state is shared per widget id,
// so it survives this panel unmounting when a build shows the running widget.
const props = withDefaults(
  defineProps<{
    widgetId: string
    widgetTitle: string
    /** No AI key/credits yet — keep the thread visible but disable the composer. */
    disabled?: boolean
    /**
     * The editor panel owns one rail that stays mounted across Chat / Wires / Code.
     * When this chat is hosted there, hide the copy that would otherwise sit inside
     * the conversation column and remount on every tab switch.
     */
    hideRail?: boolean
  }>(),
  { disabled: false, hideRail: false }
)

const emit = defineEmits<{
  rename: [title: string]
  'update:draft': [value: string]
  'update:jumpableIds': [ids: string[]]
}>()

import { notify } from '~/utils/notify'
import { useRelativeTime } from '~/composables/ui-chrome/useRelativeTime'

const { t, locale } = useI18n({ useScope: 'global' })
const { relativeTime } = useRelativeTime(() => t('widget.chat.now'), { locale })
const chat = useWidgetChat(() => props.widgetId)
const { messages, sending, backgroundBuilding, error, history, contextTokens, contextLimit, contextRatio, compacting } = chat
const { prefs, toggle, toggleReasoning, toggleVenue } = useWidgetChatPrefs(() => props.widgetId)
const attachments = useWidgetChatAttachments(() => props.widgetId)
/** Files staged for the next turn (top-level so the template unwraps it). */
const staged = attachments.staged
const buildState = useWidgetBuildState()
const view = useWidgetView()
// The reading head shared with the Wires/Code tabs — this panel only needs to settle
// it when the user explicitly asks to RUN a version from the transcript.
const versionPick = useWidgetVersionPick()

// Shared + durable per widget (see useWidgetDraft): a plain local ref meant that toggling to
// the running-widget view — which unmounts this panel — or reloading threw away whatever the
// user had typed but not yet sent.
const { draft, set: setDraft, hydrate: hydrateDraft, clear: clearDraft } = useWidgetDraft(() => props.widgetId)
// The host (PromptPanel) watches the draft to drive search-before-create —
// matching existing widgets while the user is still describing the new one.
watch(draft, (v) => emit('update:draft', v))
// Warm the prompt cache for the turn being typed, on a short pause, so it starts warm
// when sent (see useWidgetChat's prewarm — throttled there to once per prefix).
let warmTimer: ReturnType<typeof setTimeout> | null = null
watch(draft, (v) => {
  if (warmTimer) clearTimeout(warmTimer)
  warmTimer = setTimeout(() => { void chat.prewarm(v) }, 600)
})
// Read back anything typed in a previous session / before the last unmount.
onMounted(() => { void hydrateDraft() })
// Plain ref, not useTemplateRef: the latter throws under mountSuspended in tests.
const composer = ref<{ vanishAndSubmit: () => void } | null>(null)
const rootEl = ref<HTMLElement | null>(null)
const naming = ref(false)
// A background (detached, server-side) build counts as busy: one turn at a time.
//
// `naming` deliberately does NOT. Auto-titling is cosmetic and runs beside the turn, but
// it used to gate the composer — and it is cleared only by its own promise settling, so a
// title request that never came back disabled the input for the rest of the session with
// no Stop to press (the Stop button used to render on `sending` alone). Two independent
// fixes: the request is deadlined now (see generateTitle), and a name being decided is no
// longer a reason the user cannot type.
// A fold is a turn too — it spends tokens and rewrites the thread — so it gates the
// composer exactly like a build, and Stop reaches it.
const busy = computed(() => sending.value || backgroundBuilding.value || compacting.value)

// Stick to the latest turn the same way the other threads do: follow only while
// the reader is already at the bottom; when they have scrolled up, a jump pill
// appears instead of yanking them down. Opening the panel and starting a turn
// always land on the tail — that is the message they came to see.
const { el: threadEl, atBottom, onScroll, scrollToBottom, follow } = useChatScroll()
const threadInner = ref<HTMLElement | null>(null)

function stickToLatest() {
  follow()
}

watch(
  () => messages.value.map((m) => `${m.id}:${m.content.length}:${m.pending ? 1 : 0}`).join('|'),
  stickToLatest
)
watch(busy, (on) => { if (on) scrollToBottom() })

const activeVersionId = computed(() => chat.record.value?.activeVersionId ?? null)
// The version the BUILDER is reading — moved by a rail click, shared with the Wires
// and Code tabs (useWidgetVersionPick). Distinct from the one the widget is running.
const selectedVersionId = computed(() => chat.selectedVersion.value?.id ?? null)
// What this widget inherited: the commits made before this copy existed, and the
// identity it carries since inception (see ~/widgets/lineage). An installed or
// community-added widget has a past that no local version can represent — without
// these the rail would show it as though it had been born here.
const ancestry = computed(() => chat.record.value?.ancestry ?? [])
const lineage = computed(() => chat.record.value?.lineage)
// Per-message "reasoning" disclosures the user has expanded.
const openThinking = ref<Set<string>>(new Set())

// ── the rail's jump-to-its-message affordance ──
//
// Whether this conversation is the viewer's own. Attribution is stamped at commit
// time (WidgetVersionProvenance), so an installed widget arrives carrying SOMEONE
// ELSE's versions — and never their chat, because the transcript is local to the
// account that held it. A version with no recorded author is yours by construction:
// privacy mode and signed-out both commit without an id, and both are local-only.
const { userId } = useAuth()
const ownsChat = computed(() => {
  const me = userId.value
  return history.value.every((v) => {
    const author = v.provenance?.authorId
    return !author || author === me
  })
})

/** versionId → the id of the build message that produced it, for versions whose turn
 *  is still in this thread. Pruning drops old versions but a message keeps its
 *  versionId forever, so this is built from the MESSAGES and is the authority on
 *  what can actually be scrolled to. */
const buildMessageByVersion = computed(() => {
  const byVersion = new Map<string, string>()
  for (const m of messages.value) {
    if (m.versionId && !byVersion.has(m.versionId)) byVersion.set(m.versionId, m.id)
  }
  return byVersion
})

/** The rail only advertises a jump it can honour: the viewer owns the thread AND the
 *  originating turn is still in it. */
const jumpableVersionIds = computed(() => (
  ownsChat.value ? [...buildMessageByVersion.value.keys()] : []
))

watch(jumpableVersionIds, (ids) => emit('update:jumpableIds', ids), { immediate: true })

/** Briefly ringed after a jump, so the eye lands on the right bubble. */
const flashMessageId = ref<string | null>(null)
let flashTimer: ReturnType<typeof setTimeout> | null = null

// Web: Anthropic's web_search server tool during a build. Reasoning: whether the
// turn asks the model to think out loud at all — on shows it live in the pending
// bubble and, once the turn settles, persists it onto the message (see
// toggleReasoning in useWidgetChatPrefs for why that's the same switch).
const toggleButtons = computed(() => [
  {
    key: 'webSearch' as const,
    icon: 'i-lucide-globe',
    on: prefs.value.webSearch,
    label: t('widget.chat.toggles.web'),
    hint: t('widget.chat.toggles.webHint'),
    onClick: () => toggle('webSearch')
  },
  {
    key: 'reasoning' as const,
    icon: 'i-lucide-brain',
    on: prefs.value.reasoningLevel !== 'fast',
    label: t('widget.chat.toggles.reasoning'),
    hint: t('widget.chat.toggles.reasoningHint'),
    onClick: () => toggleReasoning()
  },
  // Turbo: builds run on Opus 5.5 at fast output speed (see FAST_CODEGEN_MODEL) —
  // several times faster to write, at a premium price, hence opt-in per widget.
  {
    key: 'turbo' as const,
    icon: 'i-lucide-zap',
    on: prefs.value.turbo,
    label: t('widget.chat.toggles.turbo'),
    hint: t('widget.chat.toggles.turboHint'),
    onClick: () => toggle('turbo')
  }
])

// ── the "+" menu: what this turn carries besides the text ──
// One popover with two views: the file pickers, and (one step deeper) the
// connections picker. Both produce CONTEXT for the turn, so they belong behind the
// same affordance rather than competing for room in a composer this small.
const plusOpen = ref(false)
const plusView = ref<'menu' | 'connections'>('menu')
watch(plusOpen, (open) => { if (!open) plusView.value = 'menu' })

const attachItems = computed(() => [
  { kind: 'image' as const, icon: 'i-lucide-image', label: t('widget.chat.attach.image') },
  { kind: 'pdf' as const, icon: 'i-lucide-file-text', label: t('widget.chat.attach.pdf') },
  { kind: 'text' as const, icon: 'i-lucide-file-code-2', label: t('widget.chat.attach.text') },
  { kind: 'sheet' as const, icon: 'i-lucide-file-spreadsheet', label: t('widget.chat.attach.sheet') }
])

const fileInput = ref<HTMLInputElement | null>(null)
const fileAccept = ref<string>(ATTACHMENT_ACCEPT.image)
const fileCapture = ref<'environment' | undefined>(undefined)
const { handheld: canCapturePhoto } = useCamera()

/** Open the OS picker filtered to one kind — the menu item IS the filter, so the
 *  user never lands in a file dialog showing files the model can't read. */
async function pickFiles(kind: AttachmentPicker) {
  fileAccept.value = ATTACHMENT_ACCEPT[kind]
  fileCapture.value = undefined
  plusOpen.value = false
  await nextTick()
  fileInput.value?.click()
}

/** Shoot a photo straight into the turn.
 *
 *  Deliberately the `capture` attribute rather than getUserMedia + a custom
 *  preview: this hands the whole interaction to the OS camera app, which means
 *  it works identically on iOS and Android, needs no permission choreography of
 *  ours, and gives the user the shutter, flash and focus controls they already
 *  know. useCamera exists for the case where the app must stay in the loop
 *  (scanning); attaching a photo is not that case. */
async function capturePhoto() {
  fileAccept.value = ATTACHMENT_ACCEPT.image
  fileCapture.value = 'environment'
  plusOpen.value = false
  await nextTick()
  fileInput.value?.click()
}

async function onFilesPicked(e: Event) {
  const input = e.target as HTMLInputElement
  const files = input.files
  if (!files?.length) return
  const { rejected } = await attachments.addFiles(files)
  // Same input element for every kind, so clear it or picking the same file twice
  // in a row fires no change event.
  input.value = ''
  if (!rejected.length) return
  const toast = useToast()
  for (const r of rejected) {
    toast.add({ title: t(`widget.chat.attach.reject.${r.reason}`, { name: r.name }), color: 'warning', duration: 4000 })
  }
}

function attachmentIcon(kind: 'image' | 'pdf' | 'text'): string {
  if (kind === 'image') return 'i-lucide-image'
  return kind === 'pdf' ? 'i-lucide-file-text' : 'i-lucide-file-code-2'
}

// The connections pinned to this conversation, resolved to their catalog identity
// for the chips (a venue that left the catalog still shows, by id).
//
// A pin can also be one entry of the keyless Public APIs directory
// (`public_apis:<slug>`), which has no catalog record — it would otherwise sit in the
// composer as a raw slug. The directory is a 150KB lazy import, so it is only read
// when such a pin exists, and until it lands the slug is shown de-hyphenated rather
// than the chip flickering in late.
const pinnedApiNames = ref<Record<string, string>>({})
watch(
  () => prefs.value.venueIds.filter(isPublicApiPin).join('|'),
  async (joined) => {
    if (!joined) return
    try {
      const { apis } = await loadPublicApiDirectory()
      const named: Record<string, string> = {}
      for (const id of joined.split('|')) {
        const api = findPublicApiByPin(apis, id)
        if (api) named[id] = api.name
      }
      pinnedApiNames.value = named
    } catch {
      /* the slug fallback below stands */
    }
  },
  { immediate: true }
)

function pinLabel(id: string): string {
  if (!isPublicApiPin(id)) return getVenue(id)?.name ?? id
  // Fallback while the directory loads (or once an entry has left it): the slug half
  // of `public_apis:<slug>@<docs-host>`, read back as words.
  return pinnedApiNames.value[id] ?? id.slice(id.indexOf(':') + 1).split('@')[0]!.replace(/-/g, ' ')
}

const pinnedVenues = computed(() =>
  prefs.value.venueIds.map((id) => {
    const venue = getVenue(id)
    return {
      id,
      name: pinLabel(id),
      logoUrl: venue?.logoUrl ?? null,
      logoFit: venue?.logoFit ?? 'contain'
    }
  })
)

/** Anything riding the next turn besides the prose — this is what stays visible
 *  when the composer folds away mid-build. */
const hasContext = computed(() => pinnedVenues.value.length > 0 || staged.value.length > 0)

// Hydrate the persisted thread on mount — hydrate() also RECONCILES a stale
// in-memory copy (a background build or another device may have settled turns
// while no panel was mounted).
//
// The VERSION record is read on mount too. useWidgetVersions keeps a per-instance
// `record` ref that starts empty and is only filled by refresh(), and this panel's
// instance is not the one PromptPanel refreshes — so until this line, `history` was
// empty on every fresh mount and only filled once a build (or a store ping) came
// through. The version rail simply never appeared when you opened the builder on a
// widget you had already built.
onMounted(() => {
  // Shared per-widget state may already hold the thread (this panel remounts
  // whenever the box leaves Chat). Land on the latest turn immediately, then
  // again after hydrate in case a newer copy arrives.
  if (messages.value.length) scrollToBottom()
  void chat.hydrate().then(() => scrollToBottom())
  void chat.refresh()
})

// Background-build lifecycle: a job appearing needs the "building…" bubble; a job
// settling needs the thread re-read (the built record lands via replication a beat
// after the job row flips, hence the delayed second pass). The settle also re-reads
// the VERSION history — the build's whole output is a new version.
watch(
  () => buildState.value[props.widgetId]?.status,
  (now, prev) => {
    if (now) void chat.hydrate().then(() => stickToLatest())
    else if (prev) {
      setTimeout(() => {
        void chat.hydrate().then(() => stickToLatest())
        void chat.refresh()
      }, 1200)
    }
  }
)

// The widget record changed remotely (cloud replication / another tab) — adopt the
// settled thread if it's newer than what this panel shows, and re-read the version
// history too: a remote/background build lands as a new VERSION doc, and without
// this the message bubbles updated while the version chips and restore list stayed
// frozen until the next local send.
let unbindWidgetPing: (() => void) | null = null
onMounted(() => {
  unbindWidgetPing = onStoreChange('widgets', (id) => {
    if (id === props.widgetId) {
      void chat.hydrate().then(() => stickToLatest())
      void chat.refresh()
    }
  })
})
onBeforeUnmount(() => {
  unbindWidgetPing?.()
  unbindWidgetPing = null
  if (flashTimer) clearTimeout(flashTimer)
  flashTimer = null
  if (warmTimer) clearTimeout(warmTimer)
  warmTimer = null
})

async function onSend(text?: string) {
  const msg = (text ?? draft.value).trim()
  if (!msg || busy.value || props.disabled) return
  // Clears the stored copy too, and cancels any pending debounced write so it cannot
  // resurrect the text a moment after the turn was sent.
  clearDraft()

  // Send FIRST: it appends the user turn to the thread synchronously, so the
  // conversation is visible (and survives a click-away) from the very first beat.
  const firstMessage = messages.value.length === 0
  const threadLength = messages.value.length
  const sent = chat.send(msg)

  // Auto-title on the widget's very first message, mirroring one-shot generation:
  // only when it has no versions yet AND still carries its default "Widget N" name.
  // Runs ALONGSIDE the build turn — blocking the send on a title round-trip left a
  // multi-second window where the thread looked idle and empty.
  if (firstMessage) {
    await chat.refresh()
    if (chat.isFirstPrompt.value && isDefaultWidgetTitle(props.widgetTitle)) {
      naming.value = true
      chat
        .generateTitle(msg)
        .then((title) => { if (title) emit('rename', title) })
        .catch(() => { /* cosmetic — the default title stands */ })
        .finally(() => { naming.value = false })
    }
  }

  const result = await sent
  // GIVE THE TEXT BACK when the turn was refused before it ever reached the thread.
  // send() has guards that return null without appending anything (a read-only compiled
  // copy, a job already running), and the draft was cleared up front — so the user's
  // message simply vanished and the panel looked frozen. A turn that DID start owns its
  // own bubbles, so this cannot fight the error and cancel paths: those either leave the
  // thread longer than it was, or retract the turn deliberately, which is itself a reason
  // to hand the text back.
  if (!result && messages.value.length <= threadLength) setDraft(msg)
  scrollToBottom()
}

/**
 * Stop means STOP — including the states with no in-flight fetch to abort.
 *
 * chat.stop() cancels the turn (naming it to the server so the build is not requeued and
 * re-run) and releases the mirrored background-build lock. `naming` is cleared here as a
 * belt-and-braces: it no longer gates the composer, but it does drive the auto-title
 * spinner, and Stop should never leave a spinner running.
 */
function onStop() {
  chat.stop()
  naming.value = false
}

async function onRetry() {
  await chat.retry()
  scrollToBottom()
}

// Render a version: restore it as the active version (if it isn't already), then
// flip to the running-widget view so the user SEES the code of that commit.
//
// This is the one control that means "RUN this one" — the rail beside it only moves
// the reading head. So it also settles the reading head on the same commit and marks
// the choice as made, which is what keeps the run prompt (WidgetsVersionRunPrompt)
// from asking about a version the user just deliberately asked to run.
async function onShowVersion(versionId?: string) {
  if (!versionId) return
  if (versionId !== activeVersionId.value) {
    // The version can genuinely be gone — a chat chip keeps its versionId forever while local
    // history is still pruned. Without this the view flipped anyway and showed a DIFFERENT
    // version's code as though the click had worked.
    const restored = await chat.restore(versionId)
    if (!restored) {
      notify({ level: 'warn', title: t('widget.chat.versionGone') })
      return
    }
  }
  chat.select(versionId)
  versionPick.markAnswered(props.widgetId)
  view.set(props.widgetId, 'ui')
}

/**
 * Walk the transcript back to the turn that produced a version.
 *
 * Queried out of the DOM by data attribute rather than tracked in a ref array: the
 * thread renders through a `<template v-for>` with two different bubble roots, so
 * there is no single element list to keep in sync, and a stale index here would
 * scroll to the wrong message. Returns whether it found anything.
 */
async function scrollToVersionMessage(versionId: string): Promise<boolean> {
  const messageId = buildMessageByVersion.value.get(versionId)
  const thread = threadEl.value
  if (!messageId || !thread) return false
  await nextTick()
  // Scanned rather than matched with a `[data-message-id="…"]` selector: that needs
  // CSS.escape to be safe against an arbitrary id, and CSS is a browser global the
  // test DOM does not reliably provide.
  const el = Array.from(thread.querySelectorAll('[data-message-id]'))
    .find((node) => node.getAttribute('data-message-id') === messageId) as HTMLElement | undefined
  if (!el) return false
  // Scroll the THREAD, not the page: this panel lives inside a widget box on a
  // canvas, and scrollIntoView would drag the whole canvas to reach a bubble.
  if (typeof el.getBoundingClientRect === 'function' && typeof thread.scrollTo === 'function') {
    const offset = el.getBoundingClientRect().top - thread.getBoundingClientRect().top
    thread.scrollTo({ top: thread.scrollTop + offset - thread.clientHeight / 3, behavior: 'smooth' })
  }
  // Re-arm rather than stack: clicking several nodes quickly should leave exactly
  // one bubble ringed, not race a stale timer into clearing the newest one.
  if (flashTimer) clearTimeout(flashTimer)
  flashMessageId.value = messageId
  flashTimer = setTimeout(() => { flashMessageId.value = null }, 1600)
  return true
}

/**
 * Rail click on a version THIS thread built: move the reading head onto it AND walk
 * the transcript back to the turn that produced it.
 *
 * It used to scroll and nothing else, because doing both meant restoring — silently
 * swapping the running widget out from under someone who only wanted to reread what
 * they asked for. Moving the reading head costs nothing of the sort: the widget keeps
 * running what it was running, and the Code and Wires tabs now show the commit whose
 * conversation you are looking at, which is the whole point of landing there.
 *
 * The "Built …" chip on the message you land at is still the control that RUNS it.
 */
async function onJumpToVersion(versionId: string) {
  onLoadVersion(versionId)
  await scrollToVersionMessage(versionId)
}

/**
 * Timeline rail click on any other version — installed from the marketplace, committed
 * by someone else, or one whose turn has left the thread: SHOW that version in the
 * builder (Chat rail, Wires tab, Code tab all follow it) without leaving the
 * conversation.
 *
 * It used to restore — i.e. swap the code the widget on the canvas was running — so
 * reading v4's source rebuilt a live widget as a side effect, and the Wires and Code
 * tabs each answered "which version?" from their own copy of the record. The pick is
 * now shared state and purely a reading position; the decision of what to RUN is asked
 * once, on the way back to the Widget tab (WidgetsVersionRunPrompt).
 */
function onLoadVersion(versionId: string) {
  // Local history is pruned, so a rail node can outlive the version it points at.
  if (!history.value.some((v) => v.id === versionId)) {
    notify({ level: 'warn', title: t('widget.chat.versionGone') })
    return
  }
  chat.select(versionId)
}

// The panel-owned rail (PromptPanel) needs the jump targets and the walk-back
// without remounting its own copy of this timeline. Vue unwraps the computed
// on the instance; a getter keeps the array shape either way.
defineExpose({
  get jumpableVersionIds() {
    return jumpableVersionIds.value
  },
  jumpToVersion: onJumpToVersion
})

// ── git-style version chip helpers ──
/** A short commit-like id from the version UUID (dashes stripped, first 7 chars). */
function shortId(versionId?: string): string {
  return versionId ? versionId.replace(/-/g, '').slice(0, 7) : ''
}
function shortTime(ts?: number): string {
  if (!ts) return ''
  return new Date(ts).toLocaleString(locale.value, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

/** Absolute clock for tooltips — weekday + date + time so a relative "3h" has a concrete landing. */
function absoluteTime(ts?: number): string {
  if (!ts) return ''
  return new Date(ts).toLocaleString(locale.value, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })
}

// ── recorded-action rendering ──
function actionIcon(a: WidgetChatAction): string {
  switch (a.kind) {
    case 'connector': return 'i-lucide-plug'
    case 'web-search': return 'i-lucide-globe'
    case 'api-search': return 'i-lucide-search'
    case 'probe': return 'i-lucide-radio-tower'
    case 'writing': return 'i-lucide-code'
    default: return 'i-lucide-sparkles'
  }
}
function actionLabel(a: WidgetChatAction): string {
  switch (a.kind) {
    case 'connector':
      return a.detail ? t('widget.chat.action.connector', { venue: a.detail }) : t('widget.chat.action.connectorGeneric')
    case 'web-search':
      return a.detail ? t('widget.chat.action.webSearchQuery', { query: a.detail }) : t('widget.chat.action.webSearch')
    case 'api-search':
      return a.detail ? t('widget.chat.action.apiSearch', { query: a.detail }) : t('widget.chat.action.apiSearchGeneric')
    case 'probe':
      return a.detail ? t('widget.chat.action.probe', { host: a.detail }) : t('widget.chat.action.probeGeneric')
    case 'writing':
      return t('widget.chat.action.writing')
    default:
      return t('widget.chat.action.thinking')
  }
}

// The retryable error card comes in five flavors: an interrupted build (the
// page/device closed mid-run — synthesized on hydrate), a turn that came back
// completely empty (the stream died before the model said anything), the user being out
// of credits, the AI service being unavailable, and a plain transport failure (body =
// the raw message). needCredits and aiUnavailable read alike and mean opposite things —
// one is the user's balance, the other the operator's provider — so they never share
// wording.
function errorCardIcon(m: WidgetChatMessage): string {
  if (m.interrupted) return 'i-lucide-unplug'
  if (m.truncated) return 'i-lucide-scissors'
  if (m.emptyReply) return 'i-lucide-message-square-off'
  if (m.needCredits) return 'i-lucide-coins'
  return m.aiUnavailable ? 'i-lucide-server-off' : 'i-lucide-wifi-off'
}
function errorCardTitle(m: WidgetChatMessage): string {
  if (m.interrupted) return t('widget.chat.interruptedTitle')
  if (m.truncated) return t('widget.chat.truncatedTitle')
  if (m.emptyReply) return t('widget.chat.emptyReplyTitle')
  if (m.needCredits) return t('widget.chat.needCreditsTitle')
  return m.aiUnavailable ? t('widget.chat.aiUnavailableTitle') : t('widget.chat.errorTitle')
}
function errorCardBody(m: WidgetChatMessage): string {
  // What the build itself said, when it said anything. The generic interrupted copy
  // blames a closed page — true for a real disconnect, and actively misleading for a
  // turn that ran out of time, which is the one case where the user can do something
  // about it (ask for less).
  if (m.reason) return m.reason
  if (m.interrupted) return t('widget.chat.interruptedBody')
  if (m.truncated) return t('widget.chat.truncatedBody')
  if (m.emptyReply) return t('widget.chat.emptyReplyBody')
  if (m.needCredits) return t('widget.chat.needCreditsBody')
  if (m.aiUnavailable) return t('widget.chat.aiUnavailableBody')
  // send()'s catch no longer stamps the raw exception text here (e.g. "Failed to
  // fetch") — but a message stored before that fix still might, so this stays a
  // fallback rather than always showing the friendly copy.
  return m.content || t('widget.chat.errorBody')
}

function toggleThinking(id: string) {
  const next = new Set(openThinking.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  openThinking.value = next
}

// Rotating prompt placeholders — mix of markets, open public data, embeds, and tools
// so the empty composer doesn't read as trading-only.
const widgetChatPlaceholders = computed(() => [
  t('widget.chat.placeholders.weather'),
  t('widget.chat.placeholders.earthquakes'),
  t('widget.chat.placeholders.news'),
  t('widget.chat.placeholders.worldClock'),
  t('widget.chat.placeholders.transit'),
  t('widget.chat.placeholders.airQuality'),
  t('widget.chat.placeholders.sports'),
  t('widget.chat.placeholders.github'),
  t('widget.chat.placeholders.space'),
  t('widget.chat.placeholders.fx'),
  t('widget.chat.placeholders.candles'),
  t('widget.chat.placeholders.portfolio'),
  t('widget.chat.placeholders.social'),
  t('widget.chat.placeholders.sql'),
  t('widget.chat.placeholders.calendar'),
  t('widget.chat.placeholders.webEmbed'),
  t('widget.chat.placeholders.video'),
  t('widget.chat.placeholders.countdown'),
  t('widget.chat.placeholders.cryptoFear'),
  t('widget.chat.placeholders.flights')
])

// Composer height — drag the top edge up/down to give the prompt more room. The
// SAME handle resizes the build stage while a turn runs (see stageHeight below), so
// the code being written can be given the whole panel or pushed back down to a
// glance without waiting for the build to finish.
const COMPOSER_MIN = 120
const COMPOSER_MAX = 360
const composerHeight = ref(160)
const composerResizing = ref(false)
let resizeStartY = 0
let resizeStartHeight = 0

// While the model is thinking / responding / creating, the composer does the
// OPPOSITE of folding away: it grows to take over the panel and becomes the live
// build stage, with the widget's source streaming into it (see WidgetsCodeStream).
// It springs back to its resized height once the run finishes.
//
// It used to collapse to the bare Stop row — which hid the one thing worth
// watching. A build is the app writing code; this shows it doing that.
const toolbarEl = ref<HTMLElement | null>(null)
const toolbarHeight = ref(48)
function measureToolbar() {
  if (toolbarEl.value) toolbarHeight.value = toolbarEl.value.offsetHeight
}
/** Room the textarea still needs below the toolbar to be worth showing at all —
 *  a wrapped row of context chips must never squeeze the input to nothing. */
const COMPOSER_TEXT_MIN = 44
/** Share of the panel the build stage takes. It used to be "everything but 92px",
 *  which on any normal box meant ~80% of the panel — a huge, mostly empty pane
 *  (nothing is written for the first seconds of a run) sitting on two surviving lines
 *  of conversation. Half is enough to watch the code land and still read what was
 *  asked for. */
const STAGE_SHARE = 0.5
/** …and never more than this, however tall the widget is: past it the pane is
 *  scrolling code nobody is reading, in place of the thread. */
const STAGE_MAX = 420
/** Share of the panel the RESTING composer may take, for the same reason: a fixed
 *  160px prompt box is a third of a small widget. */
const COMPOSER_SHARE = 0.45
/** Floor for the stage on a very short widget — below this it shows nothing. */
const STAGE_MIN = 150
/** Thread kept visible above a dragged-up stage: the conversation never resizes
 *  to nothing, however far the handle is pulled. */
const THREAD_MIN = 48
/** Column gap (gap-2 / the short-panel 0.25rem) + the composer's resize-handle pad
 *  (pt-1.5). Left out of the old clamp, so a composer that "fit" the panel still
 *  sat a gap below the fold and the send row was clipped. */
const COL_GAP = 8
const COL_GAP_SHORT = 4
const COMPOSER_HANDLE = 6

// The panel's own height drives the expansion, so the stage fills a maximized
// widget and still fits a small one.
const rootHeight = ref(0)
function measureRoot() {
  if (rootEl.value) rootHeight.value = rootEl.value.clientHeight
}

/** Too short for decoration: the empty state drops its icon so the headline and the
 *  composer both stay on screen. Zero means "not measured yet" (SSR, or the test
 *  DOM), which must not read as short. */
const shortPanel = computed(() => rootHeight.value > 0 && rootHeight.value < 220)

/** Pixels the column spends around the composer box — must be reserved before the
 *  composer is sized, or the send row hangs off the bottom of a short widget. */
function columnChrome(room: number): number {
  return (room > 0 && room < 220 ? COL_GAP_SHORT : COL_GAP) + COMPOSER_HANDLE
}

/** Tallest the composer / stage may be and still sit fully inside the panel. */
function composerMaxFit(room: number): number {
  return Math.max(0, room - columnChrome(room))
}

const expandedHeight = computed(() => {
  const room = rootHeight.value
  if (!room) return 260
  return Math.min(Math.max(STAGE_MIN, Math.round(room * STAGE_SHARE)), STAGE_MAX, composerMaxFit(room))
})

/** The resting composer's ceiling. A widget box is resizable down to a few rows, and
 *  the composer's height is a durable preference — so a 160px prompt in a 190px panel
 *  used to leave the conversation with nothing on screen: the thread the composer
 *  exists to continue was pushed out by the composer itself. Whatever height was
 *  dragged (or restored) is therefore capped to what the panel can actually spare,
 *  and grows straight back when the box is made taller again. */
const composerCeiling = computed(() => {
  const room = rootHeight.value
  if (!room) return COMPOSER_MAX
  const maxFit = composerMaxFit(room)
  // Leave the thread its floor when that still leaves a composer; otherwise give
  // the leftover to the prompt so the send row stays on screen (the thread can
  // collapse — the column scrolls if anything still overflows).
  const withThread = Math.max(0, maxFit - THREAD_MIN)
  const share = Math.min(withThread, Math.round(room * COMPOSER_SHARE))
  const needed = Math.min(toolbarHeight.value + COMPOSER_TEXT_MIN, maxFit)
  const fit = withThread > 0
    ? Math.max(share, Math.min(needed, withThread))
    : maxFit
  return Math.min(COMPOSER_MAX, fit)
})

/** Height the user dragged the STAGE to (null = the auto-expanded default). Kept
 *  apart from composerHeight so growing the stage mid-build doesn't also grow the
 *  prompt box the run settles back into — and so a stage the user sized once keeps
 *  that size on the next build. */
const stageHeight = ref<number | null>(null)
/** The stage's own floor — itself capped by the panel, or a short box would be handed
 *  a minimum taller than it is and the stage would overflow the widget. */
const stageMin = computed(() => {
  const ideal = toolbarHeight.value + 88
  const room = rootHeight.value
  if (!room) return ideal
  const maxFit = composerMaxFit(room)
  return Math.min(ideal, maxFit, Math.max(0, Math.min(toolbarHeight.value + 24, maxFit)))
})
const stageMax = computed(() => {
  const room = rootHeight.value || expandedHeight.value
  const maxFit = composerMaxFit(rootHeight.value || room)
  const prefer = Math.max(0, maxFit - THREAD_MIN)
  return Math.max(stageMin.value, prefer || maxFit)
})

function clampStage(px: number): number {
  return Math.min(stageMax.value, Math.max(stageMin.value, px))
}

const effectiveComposerHeight = computed(() => {
  if (busy.value) return clampStage(stageHeight.value ?? expandedHeight.value)
  const wanted = Math.max(composerHeight.value, toolbarHeight.value + COMPOSER_TEXT_MIN)
  const capped = Math.min(composerCeiling.value, wanted)
  // Last word: never taller than what the panel can actually paint, chrome included.
  return rootHeight.value ? Math.min(capped, composerMaxFit(rootHeight.value)) : capped
})

function onComposerResizeMove(e: PointerEvent) {
  const next = resizeStartHeight + (resizeStartY - e.clientY)
  // Mid-build the handle owns the stage; at rest it owns the prompt box.
  if (busy.value) stageHeight.value = clampStage(next)
  else composerHeight.value = Math.min(composerCeiling.value, Math.max(COMPOSER_MIN, next))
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
  // Start from what's on screen, so grabbing the edge mid-build doesn't jump the
  // stage to the resting prompt height first.
  resizeStartHeight = effectiveComposerHeight.value
  composerResizing.value = true
  window.addEventListener('pointermove', onComposerResizeMove)
  window.addEventListener('pointerup', stopComposerResize)
  window.addEventListener('pointercancel', stopComposerResize)
}

onBeforeUnmount(stopComposerResize)

let toolbarObserver: ResizeObserver | null = null
let rootObserver: ResizeObserver | null = null
let threadObserver: ResizeObserver | null = null
onMounted(() => {
  measureToolbar()
  measureRoot()
  if (typeof ResizeObserver === 'undefined') return
  if (toolbarEl.value) {
    toolbarObserver = new ResizeObserver(measureToolbar)
    toolbarObserver.observe(toolbarEl.value)
  }
  if (rootEl.value) {
    rootObserver = new ResizeObserver(measureRoot)
    rootObserver.observe(rootEl.value)
  }
  // Content (markdown, chips, a hydrated thread) growing inside the scroller
  // does not resize the scroller itself — watch the inner so a load that
  // finishes a frame late still lands on the latest message.
  if (threadInner.value) {
    threadObserver = new ResizeObserver(() => stickToLatest())
    threadObserver.observe(threadInner.value)
  }
})
onBeforeUnmount(() => {
  toolbarObserver?.disconnect()
  rootObserver?.disconnect()
  threadObserver?.disconnect()
})

// Re-measure across the fold: the toolbar swaps its controls for the bare Stop
// button when a turn starts, so the collapsed box has to be sized from what is
// actually rendered — measured after the swap, or a wrapped chip row gets clipped.
watch(busy, async () => {
  await nextTick()
  measureToolbar()
})

/**
 * Does this thread have more than one voice in it?
 *
 * True once a widget has been published, installed and iterated on by someone else: the
 * remix carries the original conversation and adds to it. That is exactly when a byline
 * starts earning its place — and exactly when its absence starts crediting the original
 * creators' words to whoever forked the widget last.
 *
 * Kept as a whole-thread question rather than a per-message one so a single-author
 * conversation stays clean: stamping your own avatar on every line you typed is noise,
 * and noise is how people learn to stop reading a byline.
 */
const multiAuthor = computed(() => {
  const seen = new Set<string>()
  for (const m of messages.value) {
    const who = m.author?.id || m.author?.username
    if (who) seen.add(who)
    if (seen.size > 1) return true
  }
  return false
})

// ── message bubble context menu ──
const menuMessageId = ref<string | null>(null)
const { open: menuOpen, x: menuX, y: menuY, show: showMenu, close: closeMenu } = useScopedOverlayContextMenu(
  () => `widget-chat:${props.widgetId}`
)

const menuMessage = computed(() => {
  const id = menuMessageId.value
  return id ? messages.value.find((m) => m.id === id) ?? null : null
})

/** Latest typed user turn — auto-repair chips are not editable prompts. */
const lastUserMessageId = computed(() => {
  for (let i = messages.value.length - 1; i >= 0; i--) {
    const m = messages.value[i]
    if (m?.role === 'user' && !m.auto) return m.id
  }
  return null
})

function resolveAssistantUsage(m: WidgetChatMessage): TokenUsage | null {
  if (m.usage) return m.usage
  if (m.versionId) {
    const v = history.value.find((h) => h.id === m.versionId)
    if (v?.usage) return v.usage
  }
  return null
}

function usageForMessage(m: WidgetChatMessage): TokenUsage | null {
  if (m.role === 'assistant') return resolveAssistantUsage(m)
  const idx = messages.value.findIndex((x) => x.id === m.id)
  if (idx < 0) return null
  const next = messages.value.slice(idx + 1).find((x) => x.role === 'assistant' && !x.pending)
  return next ? resolveAssistantUsage(next) : null
}

const menuUsage = computed(() => {
  const m = menuMessage.value
  return m ? usageForMessage(m) : null
})

/** Absolute send time for the open context menu (user turns that carry `at`). */
const menuSentAt = computed(() => {
  const m = menuMessage.value
  if (!m || m.role !== 'user' || !m.at) return null
  return absoluteTime(m.at)
})

/** The "12.4s · 340 tokens" line under each settled assistant turn — wall-clock
 *  plus the tokens the model WROTE. Input/cache are the prompt (the context ring),
 *  not this line. Keyed by message id (turns that predate timing/usage accounting
 *  simply have no entry). */
const turnMetaById = computed(() => {
  const out: Record<string, string> = {}
  for (const m of messages.value) {
    if (m.role !== 'assistant' || m.pending || m.error) continue
    const usage = resolveAssistantUsage(m)
    const tokens = displayAnswerTokens(usage, m.content)
    const parts: string[] = []
    if (m.durationMs != null) parts.push(formatDuration(m.durationMs))
    if (tokens > 0) parts.push(t('widget.chat.tokensUsed', { count: formatTokens(tokens) }))
    if (parts.length) out[m.id] = parts.join(' · ')
  }
  return out
})

// ── Context meter + compaction ──
//
// Every turn re-sends the whole thread on top of the capability cards and the current
// module, so a long conversation quietly raises the price of each new question. The ring
// says how full the next request is; the pill folds the older turns into a summary.

const CONTEXT_RING_R = 8
const CONTEXT_RING_C = 2 * Math.PI * CONTEXT_RING_R
const contextRingDash = computed(() => {
  const filled = CONTEXT_RING_C * contextRatio.value
  return `${filled} ${CONTEXT_RING_C - filled}`
})
// Amber once Compact appears, red once the next send folds the thread by itself — the
// ring is the only warning either is coming.
const contextRingTone = computed(() =>
  contextRatio.value >= CONTEXT_COMPACT_AUTO
    ? 'is-critical'
    : contextRatio.value >= CONTEXT_COMPACT_WARN
      ? 'is-warning'
      : ''
)
// The ring reads as a number: how full the request is, which is the one thing it exists
// to say. Matches the Copilot's badge.
const contextPct = computed(() => Math.round(contextRatio.value * 100))
const contextTip = computed(() =>
  t('widget.chat.contextTip', {
    used: formatTokens(contextTokens.value),
    limit: formatTokens(contextLimit.value),
    pct: Math.round(contextRatio.value * 100)
  })
)

const canCompact = computed(() => messages.value.length > 5)
const showCompact = computed(() => canCompact.value && contextRatio.value >= CONTEXT_COMPACT_OFFER)
const compactTip = computed(() => `${t('widget.chat.toggles.compact')} — ${t('widget.chat.toggles.compactHint')}`)

async function onCompact() {
  if (busy.value) return
  await chat.compactContext()
}

// Summary cards start collapsed — the point of folding is not to read it back.
const openSummaries = ref<Set<string>>(new Set())
function toggleSummary(id: string) {
  const next = new Set(openSummaries.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  openSummaries.value = next
}

function onMessageContextMenu(e: MouseEvent, messageId: string) {
  e.preventDefault()
  e.stopPropagation()
  menuMessageId.value = messageId
  showMenu(e.clientX, e.clientY)
}

function closeMessageMenu() {
  menuMessageId.value = null
  closeMenu()
}

async function copyMessageContent(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    const toast = useToast()
    toast.add({ title: t('widget.chat.contextMenu.copied'), color: 'success', duration: 2000 })
  } catch {
    /* clipboard unavailable */
  }
}

/** Append one dictated phrase to the draft, spacing it off whatever is already
 *  there. Appending (not replacing) is what lets a user dictate, look at it,
 *  then dictate the correction. */
function appendDictated(phrase: string) {
  const current = draft.value
  setDraft(current && !/\s$/.test(current) ? `${current} ${phrase}` : `${current}${phrase}`)
}

async function onEditLastPrompt() {
  const text = chat.editLastPrompt()
  if (!text) return
  setDraft(text)
  await nextTick()
  const ta = rootEl.value?.querySelector('textarea') as HTMLTextAreaElement | null
  ta?.focus()
}

const messageMenuItems = computed<ContextMenuItem[][]>(() => {
  const m = menuMessage.value
  if (!m) return []

  const actions: ContextMenuItem[] = [
    {
      label: t('widget.chat.contextMenu.copy'),
      icon: 'i-lucide-copy',
      disabled: !m.content.trim(),
      onSelect: () => { void copyMessageContent(m.content) }
    }
  ]

  if (m.role === 'user' && m.id === lastUserMessageId.value) {
    actions.push({
      label: t('widget.chat.contextMenu.edit'),
      icon: 'i-lucide-pencil',
      disabled: busy.value || props.disabled,
      onSelect: () => { void onEditLastPrompt() }
    })
  }

  if (m.role === 'assistant' && m.error && m.retryable) {
    actions.push({
      label: t('widget.chat.retry'),
      icon: 'i-lucide-rotate-cw',
      // Don't gate on backgroundBuilding — a Failed-to-fetch can leave a stale job
      // mirror that would permanently disable Retry while send() still no-ops.
      disabled: sending.value || naming.value || props.disabled,
      onSelect: () => { void onRetry() }
    })
  }

  return [actions]
})

// "Report this build" modal target. The version (for its prompt + code) is
// resolved from `history` by the message's versionId — the same lookup
// resolveAssistantUsage already does — rather than carried on the message
// itself, since code lives on the version, not the chat turn.
const reportModalOpen = ref(false)
const reportTarget = ref<WidgetChatMessage | null>(null)

const reportTargetVersion = computed(() => {
  const id = reportTarget.value?.versionId
  return id ? history.value.find((v) => v.id === id) ?? null : null
})

function openReportModal(m: WidgetChatMessage) {
  reportTarget.value = m
  reportModalOpen.value = true
}

// "Went well" — the positive counterpart to Report, for a turn that actually built
// a version. One click, no modal: POSTs straight to /api/widgets/like and stores
// the id here so the button can flip to its checked state. Session-only, like the
// report flow's own lack of persisted state — a reload shows the button unchecked
// again even though the server already has the row (its unique constraint keeps a
// repeat click from writing a duplicate).
const likedMessageIds = ref<Set<string>>(new Set())
const likingMessageIds = ref<Set<string>>(new Set())

async function likeBuild(m: WidgetChatMessage) {
  if (!m.versionId || likedMessageIds.value.has(m.id) || likingMessageIds.value.has(m.id)) return
  likingMessageIds.value = new Set(likingMessageIds.value).add(m.id)
  try {
    await $fetch('/api/widgets/like', {
      method: 'POST',
      body: { widgetId: props.widgetId, messageId: m.id, turnId: m.turnId, versionId: m.versionId }
    })
    likedMessageIds.value = new Set(likedMessageIds.value).add(m.id)
  } catch (err) {
    notify({
      level: 'error',
      title: t('widget.chat.like.failed'),
      description: err instanceof Error ? err.message : String(err)
    })
  } finally {
    const next = new Set(likingMessageIds.value)
    next.delete(m.id)
    likingMessageIds.value = next
  }
}
</script>

<template>
  <div ref="rootEl" class="flex h-full min-h-0 flex-col gap-2" :class="{ 'chat--short': shortPanel }">
    <!-- Named container so the version rail can shrink itself when the conversation
         beside it runs out of room (a widget box is resizable down to very little). -->
    <div class="chat-row flex min-h-0 flex-1 gap-1.5">
      <!-- Conversation + composer. Overflow-y so a box shorter than the composer
           still lets the reader reach the send row instead of clipping it. -->
      <div class="chat-col flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-y-auto">
        <!-- Thread -->
        <div class="relative min-h-0 flex-1">
        <div
          ref="threadEl"
          class="chat-thread absolute inset-0 overflow-y-auto pr-1"
          @scroll.passive="onScroll"
        >
          <div ref="threadInner" class="chat-thread-inner min-h-full space-y-3">
          <!-- Empty state. No min-height: in a box dragged down to a few rows it was
               taller than the thread it sits in, so the pitch scrolled and the icon
               was the only part on screen. -->
          <div
            v-if="!messages.length"
            class="chat-empty flex h-full flex-col items-center justify-center gap-1.5 px-4 text-center"
          >
            <UIcon name="i-lucide-sparkles" class="chat-empty-icon size-6 shrink-0 text-primary/70" />
            <p class="text-[13px] font-medium text-highlighted">{{ $t('widget.chat.emptyTitle') }}</p>
            <p class="chat-empty-body max-w-[16rem] text-[11px] leading-relaxed text-muted">{{ $t('widget.chat.emptyBody') }}</p>
          </div>

          <template v-for="m in messages" :key="m.id">
            <!-- Compacted history: what stands in for the turns above it. Deliberately
                 visible — that detail is genuinely gone from the builder's view, and a
                 conversation that silently forgot would read as a broken one. -->
            <div
              v-if="m.summary"
              :data-message-id="m.id"
              class="chat-compacted rounded-xl border border-default bg-default/40 px-3 py-2 text-[11px] leading-relaxed text-muted"
            >
              <div class="flex items-start gap-1.5">
                <UIcon name="i-lucide-fold-vertical" class="mt-0.5 size-3.5 shrink-0" />
                <div class="min-w-0 flex-1">
                  <p>
                    {{ t('widget.chat.compacted', { count: m.summary.droppedMessages }) }}
                    <span class="text-[10px] tabular-nums text-dimmed">
                      {{ formatTokens(m.summary.tokensBefore) }} → {{ formatTokens(m.summary.tokensAfter) }}
                    </span>
                  </p>
                  <button
                    type="button"
                    class="user-msg-action mt-1"
                    @click="toggleSummary(m.id)"
                  >
                    <UIcon :name="openSummaries.has(m.id) ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'" class="size-3" />
                    {{ t('widget.chat.compactedShow') }}
                  </button>
                  <p
                    v-if="openSummaries.has(m.id)"
                    class="mt-1 whitespace-pre-wrap break-words text-dimmed"
                  >{{ m.content }}</p>
                </div>
              </div>
            </div>

            <!-- User bubble -->
            <div
              v-else-if="m.role === 'user'"
              :data-message-id="m.id"
              class="flex flex-col items-end gap-1"
              :class="{ 'message-flash': flashMessageId === m.id }"
            >
              <WidgetsChatAuthorBadge v-if="multiAuthor && m.author" :author="m.author" align="end" />
              <!-- An APP-SENT turn (runtime auto-repair): a muted system chip, not a
                   user bubble — the transcript must not present it as typed input. -->
              <div
                v-if="m.auto"
                class="chat-bubble chat-bubble--user max-w-full rounded-xl rounded-br-sm border border-default bg-default/40 px-3 py-1.5 text-[11px] leading-relaxed text-muted"
                @contextmenu.prevent.stop="onMessageContextMenu($event, m.id)"
              >
                <p class="mb-0.5 flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-dimmed">
                  <UIcon name="i-lucide-wrench" class="size-3" />
                  {{ t('widget.chat.autoFix') }}
                </p>
                <p class="whitespace-pre-wrap break-words">{{ m.content }}</p>
              </div>
              <div
                v-else
                class="chat-bubble chat-bubble--user whitespace-pre-wrap break-words rounded-xl rounded-br-sm bg-primary/15 px-3 py-1.5 text-[12.5px] leading-relaxed text-highlighted ring-1 ring-primary/20"
                @contextmenu.prevent.stop="onMessageContextMenu($event, m.id)"
              >
                {{ m.content }}
              </div>
              <!-- Files this turn was sent with. Metadata only — the bytes are never
                   stored on the widget record (see WidgetChatAttachment). -->
              <div v-if="m.attachments?.length" class="chat-bubble chat-bubble--user flex flex-wrap justify-end gap-1">
                <UTooltip v-for="a in m.attachments" :key="a.id" :text="a.name">
                  <span class="context-chip">
                    <UIcon :name="attachmentIcon(a.kind)" class="size-3 shrink-0 text-primary/70" />
                    <span class="max-w-32 truncate">{{ a.name }}</span>
                  </span>
                </UTooltip>
              </div>
              <!-- Sent time + copy/edit — mirrors the quiet meta row under assistant turns.
                   Edit only on the latest typed prompt (same rule as the context menu). -->
              <div class="flex items-center justify-end gap-1.5 pr-0.5">
                <UTooltip v-if="m.at" :text="absoluteTime(m.at)">
                  <span class="inline-flex items-center gap-1 text-[10px] tabular-nums text-dimmed">
                    <UIcon name="i-lucide-clock" class="size-3 shrink-0" />
                    {{ relativeTime(m.at) }}
                  </span>
                </UTooltip>
                <button
                  type="button"
                  class="user-msg-action"
                  :aria-label="$t('widget.chat.contextMenu.copy')"
                  @click="copyMessageContent(m.content)"
                >
                  <UIcon name="i-lucide-copy" class="size-3" />
                  <span class="user-msg-action-label">{{ $t('widget.chat.contextMenu.copy') }}</span>
                </button>
                <button
                  v-if="!m.auto && m.id === lastUserMessageId"
                  type="button"
                  class="user-msg-action"
                  :disabled="busy || disabled"
                  :aria-label="$t('widget.chat.contextMenu.edit')"
                  @click="onEditLastPrompt"
                >
                  <UIcon name="i-lucide-pencil" class="size-3" />
                  <span class="user-msg-action-label">{{ $t('widget.chat.contextMenu.edit') }}</span>
                </button>
              </div>
            </div>

            <!-- Assistant bubble -->
            <div
              v-else
              :data-message-id="m.id"
              class="flex flex-col items-start gap-1.5"
              :class="{ 'message-flash': flashMessageId === m.id }"
            >
              <!-- Whose session produced this build. On a remixed thread that is the
                   difference between "the agent said" and "the agent said, for them". -->
              <WidgetsChatAuthorBadge v-if="multiAuthor && m.author" :author="m.author" />

              <!-- Auth gate: platform mode without a session -->
              <WidgetsAiGateBanner v-if="m.authRequired" class="w-full" @resolved="onRetry" />

              <!-- Friendly error card with a Retry affordance (transient failures) -->
              <div
                v-else-if="m.error && m.retryable"
                class="w-full rounded-xl rounded-bl-sm border border-error/40 bg-error/10 px-3 py-2 text-[12.5px] leading-relaxed"
                @contextmenu.prevent.stop="onMessageContextMenu($event, m.id)"
              >
                <p class="flex items-center gap-1.5 font-medium text-error">
                  <UIcon :name="errorCardIcon(m)" class="size-3.5" />
                  {{ errorCardTitle(m) }}
                </p>
                <p v-if="errorCardBody(m)" class="mt-0.5 break-words text-[11px] text-muted">{{ errorCardBody(m) }}</p>
                <UButton
                  size="xs"
                  color="error"
                  variant="soft"
                  class="mt-2 gap-1"
                  icon="i-lucide-rotate-cw"
                  :disabled="sending || naming || disabled"
                  :aria-label="$t('widget.chat.retry')"
                  @click="onRetry"
                >
                  {{ $t('widget.chat.retry') }}
                </UButton>
              </div>

              <!-- Live activity while this reply is still streaming with no text yet.
                   ONE path regardless of where the work is actually happening: a detached
                   build (this device reconnected mid-build, or another device started it)
                   looks exactly like a build streaming in this tab — same compact dots,
                   same phase-aware label (useGenerationStatus falls back to the mirrored
                   remote phase once nothing is streaming locally). No separate "running on
                   our servers" card: the user shouldn't need to know or care where. -->
              <div
                v-else-if="m.pending && !m.content"
                class="w-full rounded-xl rounded-bl-sm border border-default bg-default/40 p-2.5"
                @contextmenu.prevent.stop="onMessageContextMenu($event, m.id)"
              >
                <!-- One line only: the composer below has grown into the build stage,
                     which carries the reasoning, the reference chips and the code. Two
                     readouts of one run, clipped differently, read as two runs. -->
                <WidgetsGenerationActivity :widget-id="widgetId" hide-code compact />
              </div>

              <!-- The reply text (streams in) -->
              <div
                v-else
                class="chat-bubble chat-bubble--assistant rounded-xl rounded-bl-sm border px-3 py-1.5 text-[12.5px] leading-relaxed"
                :class="m.error
                  ? 'border-error/40 bg-error/10 text-error'
                  : 'border-default bg-default/50 text-highlighted'"
                @contextmenu.prevent.stop="onMessageContextMenu($event, m.id)"
              >
                <CodeMarkdownBody
                  :source="m.content"
                  :active="m.pending"
                  class="break-words"
                />

                <!-- Recorded actions this turn (persisted; survives reloads + sync) -->
                <div v-if="m.actions?.length" class="mt-1.5 flex flex-col gap-0.5">
                  <span
                    v-for="(a, i) in m.actions"
                    :key="i"
                    class="inline-flex items-center gap-1 text-[10.5px] text-muted"
                  >
                    <UIcon :name="actionIcon(a)" class="size-3 shrink-0 text-primary/70" />
                    <span class="truncate">{{ actionLabel(a) }}</span>
                    <span
                      v-if="a.kind === 'web-search' && a.results?.length"
                      class="shrink-0 text-dimmed"
                    >· {{ $t('widget.chat.action.results', { count: a.results.length }) }}</span>
                  </span>
                </div>

                <!-- Reasoning (thinking history), collapsed by default -->
                <div v-if="m.thinking" class="mt-1.5">
                  <button
                    type="button"
                    class="inline-flex items-center gap-1 text-[10.5px] font-medium text-dimmed transition-colors hover:text-muted"
                    @click="toggleThinking(m.id)"
                  >
                    <UIcon :name="openThinking.has(m.id) ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'" class="size-3" />
                    <UIcon name="i-lucide-brain" class="size-3" />
                    {{ openThinking.has(m.id) ? $t('widget.chat.hideReasoning') : $t('widget.chat.showReasoning') }}
                  </button>
                  <p
                    v-if="openThinking.has(m.id)"
                    class="mt-1 max-h-40 overflow-auto whitespace-pre-wrap rounded-lg border border-default bg-default/40 p-2 text-[11px] leading-relaxed text-muted"
                  >{{ m.thinking }}</p>
                </div>

                <!-- Built-a-version button: renders that version + shows short id/time -->
                <UTooltip v-if="m.builtVersion" :text="$t('widget.chat.viewVersion')">
                  <button
                    type="button"
                    class="version-chip mt-1.5"
                    @click="onShowVersion(m.versionId)"
                  >
                    <UIcon name="i-lucide-check-circle" class="size-3" />
                    <span>{{ $t('widget.chat.built') }}</span>
                    <span v-if="m.versionId" class="version-chip-id">{{ shortId(m.versionId) }}</span>
                    <span v-if="m.builtAt" class="version-chip-time">{{ shortTime(m.builtAt) }}</span>
                  </button>
                </UTooltip>

                <!-- What is actually wrong with the code this turn produced. These findings were
                     computed and then discarded: the bubble turned red and said nothing, so a
                     widget with no render() export, a syntax error or a blocked fetch() shipped
                     under a cheerful "I built your chart!" with the diagnosis nowhere. The next
                     turn is now told too (see useWidgetChat.recentIssues). -->
                <ul
                  v-if="m.issues?.length"
                  class="mt-1.5 flex flex-col gap-1 rounded-lg border border-error/30 bg-error/5 p-2"
                >
                  <li
                    v-for="(issue, i) in m.issues"
                    :key="i"
                    class="flex items-start gap-1.5 text-[11px] leading-relaxed text-error"
                  >
                    <UIcon name="i-lucide-alert-triangle" class="mt-0.5 size-3 shrink-0" />
                    <span class="min-w-0">{{ issue }}</span>
                  </li>
                </ul>
              </div>

              <!-- Stopped mid-sentence, on purpose. The reply above is kept (that is
                   what the user was reading when they pressed Stop); this says why it
                   ends where it does, and offers the way to pick it back up. -->
              <div v-if="m.stopped" class="flex items-center gap-1.5 pl-1">
                <p class="inline-flex items-center gap-1 text-[10px] text-dimmed">
                  <UIcon name="i-lucide-square" class="size-2.5 shrink-0" />
                  {{ $t('widget.chat.stoppedNote') }}
                </p>
                <button
                  type="button"
                  class="stopped-retry"
                  :disabled="busy || disabled"
                  @click="onRetry"
                >
                  <UIcon name="i-lucide-rotate-cw" class="size-2.5" />
                  {{ $t('widget.chat.retry') }}
                </button>
              </div>

              <!-- What this reply cost (wall-clock + tokens), plus a way to say the
                   build went well (only once it actually built a version) or flag
                   it as broken. Shown once the turn has settled — never while a
                   reply is still streaming, and never on the sign-in gate (there's
                   no build yet to report). -->
              <div v-if="!m.pending && !m.authRequired" class="flex items-center gap-2 pl-1">
                <p
                  v-if="turnMetaById[m.id]"
                  class="inline-flex items-center gap-1 text-[10px] tabular-nums text-dimmed"
                >
                  <UIcon name="i-lucide-timer" class="size-3 shrink-0" />
                  {{ turnMetaById[m.id] }}
                </p>
                <button
                  v-if="m.builtVersion && m.versionId"
                  type="button"
                  class="like-build-btn"
                  :class="{ 'is-liked': likedMessageIds.has(m.id) }"
                  :disabled="likedMessageIds.has(m.id) || likingMessageIds.has(m.id)"
                  @click="likeBuild(m)"
                >
                  <UIcon :name="likedMessageIds.has(m.id) ? 'i-lucide-check' : 'i-lucide-thumbs-up'" class="size-3" />
                  {{ likedMessageIds.has(m.id) ? t('widget.chat.like.sentButton') : t('widget.chat.like.button') }}
                </button>
                <button
                  type="button"
                  class="report-build-btn"
                  @click="openReportModal(m)"
                >
                  <UIcon name="i-lucide-flag" class="size-3" />
                  {{ t('widget.chat.report.button') }}
                </button>
              </div>

              <!-- Quick-reply options: the answers to the question just asked.
                   selectedOption is persisted so the pick stays checked in history. -->
              <CommonChoiceOptions
                v-if="m.options?.length && !m.pending"
                :options="m.options"
                :selected="m.selectedOption"
                :label="m.selectedOption ? $t('widget.chat.chose') : $t('widget.chat.replyWith')"
                :disabled="busy || disabled"
                @select="onSend"
              />
            </div>
          </template>
          </div>
        </div>
        <UTooltip v-if="!atBottom && messages.length" :text="t('widget.chat.jumpToLatest')">
          <UButton
            icon="i-lucide-arrow-down"
            color="neutral"
            variant="solid"
            size="xs"
            square
            class="absolute bottom-2 left-1/2 z-10 -translate-x-1/2 rounded-full shadow-md"
            :aria-label="t('widget.chat.jumpToLatest')"
            @click="scrollToBottom('smooth')"
          />
        </UTooltip>
        </div>

        <p v-if="error && !messages.some((m) => m.error)" class="shrink-0 text-xs text-error">{{ error }}</p>

        <!-- Composer — drag the top edge to resize vertically (mid-build it resizes the
             live code stage instead) -->
        <div class="group/composer relative shrink-0 pt-1.5">
          <div
            class="absolute inset-x-0 top-0 z-10 flex h-3 cursor-row-resize touch-none items-center justify-center"
            role="separator"
            aria-orientation="horizontal"
            :aria-label="busy ? $t('widget.chat.resizeStage') : $t('widget.chat.resizeComposer')"
            @pointerdown="onComposerResizeStart"
          >
            <UIcon
              name="i-lucide-ellipsis"
              class="size-3.5 text-dimmed opacity-0 transition group-hover/composer:opacity-100"
              :class="composerResizing ? 'opacity-100 text-muted' : ''"
            />
          </div>
          <div
            class="composer-box relative h-full min-h-0 overflow-hidden rounded-xl border border-default focus-within:border-primary/60"
            :class="{ 'composer-box--anim': !composerResizing, 'composer-box--building': busy }"
            :style="{ height: `${effectiveComposerHeight}px`, '--composer-toolbar-h': `${toolbarHeight}px` }"
          >
            <!-- Fill on a clipped child: bg on the bordered node paints square
                 ears past the radius under the widget shell's backdrop-blur. -->
            <div class="pointer-events-none absolute inset-0 bg-default/40" aria-hidden="true" />
            <CommonPlaceholdersAndVanishInput
              ref="composer"
              :model-value="draft"
              class="composer-input relative"
              @update:model-value="setDraft"
              :class="{ 'composer-input--folded': busy }"
              :placeholders="busy ? [] : widgetChatPlaceholders"
              :disabled="disabled || busy"
              multiline
              @vanish="(text: string) => onSend(text)"
            />
            <!-- The build stage: the grown composer's contents while a turn runs. The
                 input stays mounted underneath (hidden) so the draft, the send ref and
                 the vanish canvas survive the swap untouched. -->
            <WidgetsCodeStream v-if="busy" :widget-id="widgetId" class="composer-stage" />
            <div
              ref="toolbarEl"
              class="composer-toolbar absolute inset-x-0 bottom-0 flex flex-col gap-1.5"
              :class="busy ? 'pt-1.5' : 'pt-6'"
            >
              <!-- What this turn carries: pinned connections + staged files. Stays put
                   while the input folds away mid-build. -->
              <div v-if="hasContext" class="flex flex-wrap items-center gap-1">
                <UTooltip
                  v-for="v in pinnedVenues"
                  :key="v.id"
                  :text="$t('widget.chat.connections.pinnedHint', { name: v.name })"
                >
                  <span class="context-chip">
                    <span
                      class="flex size-3.5 shrink-0 items-center justify-center overflow-hidden rounded-[3px]"
                      :class="v.logoUrl ? (v.logoFit === 'contain' ? 'bg-white' : 'bg-default') : 'bg-elevated'"
                    >
                      <img
                        v-if="v.logoUrl"
                        :src="v.logoUrl"
                        :alt="v.name"
                        class="size-full"
                        :class="v.logoFit === 'cover' ? 'object-cover' : 'object-contain'"
                      >
                      <span v-else class="text-[8px] font-semibold text-muted">{{ v.name.charAt(0) }}</span>
                    </span>
                    <span class="max-w-24 truncate">{{ v.name }}</span>
                    <button
                      v-if="!busy"
                      type="button"
                      class="context-chip-x"
                      :aria-label="$t('widget.chat.connections.remove', { name: v.name })"
                      @click="toggleVenue(v.id)"
                    >
                      <UIcon name="i-lucide-x" class="size-2.5" />
                    </button>
                  </span>
                </UTooltip>

                <UTooltip
                  v-for="a in staged"
                  :key="a.id"
                  :text="a.name"
                >
                  <span class="context-chip">
                    <img
                      v-if="a.kind === 'image' && a.url"
                      :src="a.url"
                      :alt="a.name"
                      class="size-3.5 shrink-0 rounded-[3px] object-cover"
                    >
                    <UIcon v-else :name="attachmentIcon(a.kind)" class="size-3 shrink-0 text-primary/70" />
                    <span class="max-w-24 truncate">{{ a.name }}</span>
                    <button
                      v-if="!busy"
                      type="button"
                      class="context-chip-x"
                      :aria-label="$t('widget.chat.attach.remove', { name: a.name })"
                      @click="attachments.remove(a.id)"
                    >
                      <UIcon name="i-lucide-x" class="size-2.5" />
                    </button>
                  </span>
                </UTooltip>
              </div>

              <div class="flex items-center justify-between gap-2">
                <!-- Controls fold away with the input: a running turn shows only what it
                     carries and the way to stop it. -->
                <div v-if="!busy" class="composer-toggles flex flex-wrap items-center gap-1">
                  <UPopover v-model:open="plusOpen" :content="{ side: 'top', align: 'start', sideOffset: 6 }" :ui="{ content: 'w-72 p-1.5' }">
                    <UTooltip :text="$t('widget.chat.attach.add')">
                      <button
                        type="button"
                        class="composer-plus"
                        :class="{ 'composer-toggle-on': plusOpen }"
                        :disabled="disabled"
                        :aria-label="$t('widget.chat.attach.add')"
                      >
                        <UIcon name="i-lucide-plus" class="size-3.5" />
                      </button>
                    </UTooltip>

                    <template #content>
                      <!-- Step 1: what to add. -->
                      <div v-if="plusView === 'menu'" class="flex flex-col">
                        <button
                          v-for="item in attachItems"
                          :key="item.kind"
                          type="button"
                          class="plus-row"
                          @click="pickFiles(item.kind)"
                        >
                          <UIcon :name="item.icon" class="size-3.5 shrink-0 text-muted" />
                          <span class="flex-1 text-left">{{ item.label }}</span>
                        </button>
                        <!-- Phones and tablets only: on a desktop "take a photo"
                             opens a webcam nobody wants pointed at their face. -->
                        <button v-if="canCapturePhoto" type="button" class="plus-row" @click="capturePhoto">
                          <UIcon name="i-lucide-camera" class="size-3.5 shrink-0 text-muted" />
                          <span class="flex-1 text-left">{{ $t('widget.chat.attach.camera') }}</span>
                        </button>
                        <span class="plus-sep" aria-hidden="true" />
                        <button type="button" class="plus-row" @click="plusView = 'connections'">
                          <UIcon name="i-lucide-plug" class="size-3.5 shrink-0 text-muted" />
                          <span class="flex-1 text-left">{{ $t('widget.chat.connections.title') }}</span>
                          <span v-if="prefs.venueIds.length" class="plus-count">{{ prefs.venueIds.length }}</span>
                          <UIcon name="i-lucide-chevron-right" class="size-3.5 shrink-0 text-dimmed" />
                        </button>
                      </div>

                      <!-- Step 2: which connections this conversation should know about. -->
                      <div v-else class="flex flex-col gap-1">
                        <button type="button" class="plus-back" @click="plusView = 'menu'">
                          <UIcon name="i-lucide-chevron-left" class="size-3.5" />
                          {{ $t('widget.chat.connections.title') }}
                        </button>
                        <WidgetsChatConnectionsPicker
                          :selected="prefs.venueIds"
                          @toggle="toggleVenue"
                          @connect="plusOpen = false"
                        />
                      </div>
                    </template>
                  </UPopover>

                  <UTooltip
                    v-for="b in toggleButtons"
                    :key="b.key"
                    :text="`${b.label} — ${b.hint}`"
                  >
                    <button
                      type="button"
                      class="composer-toggle"
                      :class="{ 'composer-toggle-on': b.on }"
                      :aria-pressed="b.on"
                      :aria-label="b.label"
                      @click="b.onClick()"
                    >
                      <UIcon :name="b.icon" class="size-3.5" />
                      <span class="composer-toggle-label">{{ b.label }}</span>
                    </button>
                  </UTooltip>

                  <!-- How full the next request is, then the thing to do about it. The
                       two read as one control: the number says the thread is getting
                       expensive, the fold is what shrinks it. -->
                  <UTooltip v-if="messages.length" :text="contextTip">
                    <span class="context-badge" :class="contextRingTone" :aria-label="contextTip">
                      <svg class="context-badge-ring" viewBox="0 0 20 20" aria-hidden="true">
                        <circle class="context-badge-track" cx="10" cy="10" :r="CONTEXT_RING_R" fill="none" stroke-width="2" />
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
                      <span class="context-badge-level tabular-nums">{{ contextPct }}</span>
                    </span>
                  </UTooltip>

                  <UTooltip v-if="showCompact" :text="compactTip">
                    <button
                      type="button"
                      class="context-compact"
                      :disabled="busy"
                      :aria-label="$t('widget.chat.toggles.compact')"
                      @click="onCompact"
                    >
                      <UIcon
                        :name="compacting ? 'i-lucide-loader-2' : 'i-lucide-fold-vertical'"
                        class="size-3"
                        :class="{ 'animate-spin': compacting }"
                      />
                    </button>
                  </UTooltip>

                  <!-- Dictation. Renders only where the browser has speech
                       recognition; describing a widget out loud beats typing it on a
                       phone by a wide margin. First control dropped when the box is
                       too narrow to hold the row on one line — see .composer-voice. -->
                  <AccountMessagesEmojiTrigger
                    :stickers="false"
                    side="top"
                    align="start"
                    @select="(value) => appendDictated(value)"
                  />
                  <span class="composer-voice inline-flex">
                    <NativeVoiceButton :disabled="disabled || busy" @text="appendDictated" />
                  </span>
                </div>
                <!-- No busy mark here on purpose: the stage above already carries the
                     live status line, the spinner and the line count, and a second
                     "Crafting…" in the corner only competed with it. -->

                <!-- Send and Stop swap on `busy`, NOT on `sending`. They used to swap on
                     `sending` while the INPUT was disabled by the wider `busy`, so every
                     state that is busy-without-streaming — a mirrored background build,
                     and formerly a stuck auto-title — rendered a disabled Send over a
                     dead input: nothing to type into and nothing to press. Whatever
                     closes the composer must also offer the way out of it. -->
                <UButton
                  v-if="!busy"
                  size="xs"
                  color="primary"
                  class="ml-auto shrink-0 gap-1"
                  :disabled="!draft.trim() || disabled"
                  :aria-label="$t('widget.chat.send')"
                  @click="composer?.vanishAndSubmit()"
                >
                  <UIcon name="i-lucide-arrow-up" class="size-3.5" />
                  <!-- The shortcut hint is the first thing to go when the box is
                       narrow: the arrow is the button, the kbds are a reminder. -->
                  <span class="send-kbd flex items-center gap-0.5">
                    <UKbd value="meta" size="sm" />
                    <UKbd value="enter" size="sm" />
                  </span>
                </UButton>
                <UButton
                  v-else
                  size="xs"
                  color="neutral"
                  variant="subtle"
                  icon="i-lucide-square"
                  class="ml-auto shrink-0"
                  :aria-label="$t('widget.stop')"
                  @click="onStop"
                />
              </div>
            </div>
          </div>

          <!-- One input for every picker; `accept` is set by the menu item that opened it.
               `capture` is set only by the camera item — present at all (even empty)
               it makes some Android builds skip the gallery, which is wrong for the
               plain image picker. -->
          <input
            ref="fileInput"
            type="file"
            multiple
            class="hidden"
            :accept="fileAccept"
            :capture="fileCapture"
            @change="onFilesPicked"
          >
        </div>
      </div>

      <!-- Version timeline: every build as a node on a rail, newest at the top, each
           stamped with when it landed and who committed it. Clicking one scrolls back
           to the message that built it when this thread is the one that did, and
           otherwise loads that version's code without leaving the chat.
           Hidden when the host (PromptPanel) already draws the one shared rail. -->
      <WidgetsVersionRail
        v-if="!hideRail && (history.length || ancestry.length)"
        :history="history"
        :ancestry="ancestry"
        :lineage="lineage"
        :active-version-id="activeVersionId"
        :selected-version-id="selectedVersionId"
        :jumpable-ids="jumpableVersionIds"
        @select="onLoadVersion"
        @jump="onJumpToVersion"
      />
    </div>

    <Teleport to="body">
      <div v-if="composerResizing" class="fixed inset-0 z-[100] cursor-row-resize" />
    </Teleport>

    <UiContextMenu
      :open="menuOpen"
      :x="menuX"
      :y="menuY"
      :items="messageMenuItems"
      :show-report-bug="false"
      @close="closeMessageMenu"
    >
      <template v-if="menuUsage || menuSentAt" #top>
        <div class="px-2.5 py-2 text-[11px] text-dimmed">
          <template v-if="menuUsage">
            {{ $t('library.versionTokensDetail', {
              input: formatTokens(menuUsage.inputTokens),
              output: formatTokens(menuUsage.outputTokens)
            }) }}
          </template>
          <template v-else-if="menuSentAt">
            {{ $t('widget.chat.sentAt', { time: menuSentAt }) }}
          </template>
        </div>
      </template>
    </UiContextMenu>

    <WidgetsReportBuildModal
      v-model:open="reportModalOpen"
      :widget-id="widgetId"
      :message-id="reportTarget?.id ?? null"
      :turn-id="reportTarget?.turnId ?? null"
      :version-id="reportTarget?.versionId ?? null"
      :prompt="reportTargetVersion?.prompt ?? null"
      :code="reportTargetVersion?.code ?? null"
      :response="reportTarget?.content ?? null"
      :thinking="reportTarget?.thinking ?? null"
    />
  </div>
</template>

<style scoped>
.chat-caret {
  margin-left: 1px;
  animation: chat-caret-blink 1s steps(2, start) infinite;
  color: var(--ui-primary);
}

@keyframes chat-caret-blink {
  to {
    opacity: 0;
  }
}

/* Inline-size only: the row's width is handed down by the panel, but its HEIGHT is
   still negotiated with the composer below it, which block containment would break. */
.chat-row {
  container: widget-chat / inline-size;
}

/* ── how the conversation answers its own width ──
   A widget box is resized by hand, from a couple of hundred pixels to a maximized
   screen, and the panel inside it has to hold at both ends. Everything below is
   keyed to the CHAT ROW's width rather than the viewport's: what matters is the room
   this conversation has, which on a canvas of many boxes the viewport cannot say. */

/* Default (roughly 22–46rem): bubbles leave a margin that shows who is speaking. */
.chat-bubble--user {
  max-width: 85%;
}

.chat-bubble--assistant {
  max-width: 92%;
}

/* Narrow box: the speaking-side margin costs more than it says. Bubbles take the
   width and keep their rounded corner as the only side marker. */
@container widget-chat (max-width: 22rem) {
  .chat-bubble--user,
  .chat-bubble--assistant {
    max-width: 100%;
  }

  /* Words off the controls; the icons and their hit targets stay. */
  .composer-toggle-label,
  .send-kbd,
  .user-msg-action-label {
    display: none;
  }

  .composer-toggle {
    padding-inline: 0.35rem;
  }

  .chat-empty-body {
    display: none;
  }
}

/* Narrower than the control row is wide. The row must NOT wrap here: the toolbar is
   anchored to the foot of the composer, so every line it gains is a line the composer
   has to grow by — and in a short box that is how the send button ends up hanging
   below the widget. Dictation goes first (it is a convenience, and the keyboard is
   right there); web search keeps its place because it changes what the build can do. */
@container widget-chat (max-width: 15rem) {
  .composer-toggles {
    flex-wrap: nowrap;
  }

  .composer-voice {
    display: none;
  }

  /* Dropped with dictation, and for the same reason: the row has to stay on one line.
     The meter is a hint and the fold is reachable from a wider box — the auto-fold at
     the ceiling keeps working regardless. */
  .context-badge,
  .context-compact {
    display: none;
  }
}

/* Very short box (a widget dragged down to a few rows): the empty pitch keeps its
   headline and drops the ornament rather than scrolling. Driven by the measured
   panel height, not a container query — the row is an INLINE-size container (its
   height is still being negotiated with the composer), so it cannot be asked how
   tall it is. */
.chat--short .chat-empty-icon {
  display: none;
}

.chat--short .chat-empty {
  gap: 0.25rem;
}

/* Every gap and inset the conversation can give back, it gives back — a box this
   short has room for one thing at a time, and that thing is the text. */
.chat--short .chat-col {
  gap: 0.25rem;
}

/* The resting insets are sized for a composer with room to breathe; in a short box
   they are most of it. Tighten them to the toolbar's measured height so a line of
   what is being typed is still on screen. */
.chat--short .composer-input :deep(textarea),
.chat--short .composer-input :deep(.absolute.inset-0) {
  padding-top: 0.35rem;
  padding-bottom: calc(var(--composer-toolbar-h, 2.5rem) + 0.25rem);
}

/* The toolbar's top inset only exists so its gradient has something to fade over.
   In a short box that fade is most of the writing area — take it back. */
.chat--short .composer-toolbar {
  padding-top: 0.375rem;
}

/* Wide box — a maximized widget, or a full-screen workspace. Prose set across 1000px
   is unreadable however pretty the bubble is, so the thread stops growing with the
   box and centres itself instead, and the type comes up to match the extra room. */
@container widget-chat (min-width: 46rem) {
  .chat-thread {
    --chat-measure: 52rem;
  }

  .chat-thread > * {
    max-width: var(--chat-measure);
    margin-inline: auto;
  }

  .chat-bubble {
    font-size: 13.5px;
  }

  .chat-bubble--user {
    max-width: 75%;
  }

  .chat-bubble--assistant {
    max-width: 82%;
  }
}

/* Where a rail jump landed. A ring rather than a background wash: it has to read on
   both the user bubble (primary tint) and the assistant bubble (neutral) without
   recolouring either. Fades itself out, so nothing has to clean up the styling. */
.message-flash {
  border-radius: 0.85rem;
  animation: message-flash 1.6s ease-out;
}

@keyframes message-flash {
  0%,
  55% {
    box-shadow: 0 0 0 2px color-mix(in oklch, var(--ui-primary) 55%, transparent);
  }
  100% {
    box-shadow: 0 0 0 2px transparent;
  }
}

/* Respect a user who has asked the OS for less motion: keep the cue, drop the pulse. */
@media (prefers-reduced-motion: reduce) {
  .message-flash {
    animation-duration: 0.01s;
    box-shadow: 0 0 0 2px color-mix(in oklch, var(--ui-primary) 40%, transparent);
  }
}

/* "Pick it back up" next to a stopped turn — quieter than the error card's Retry,
   because a stopped turn is not a failure. */
.stopped-retry {
  display: inline-flex;
  align-items: center;
  gap: 0.2rem;
  border-radius: 9999px;
  border: 1px solid var(--ui-border);
  padding: 0 0.35rem;
  font-size: 10px;
  font-weight: 550;
  color: var(--ui-text-dimmed);
  cursor: pointer;
  transition: color 0.15s, border-color 0.15s;
}

.stopped-retry:hover:not(:disabled) {
  color: var(--ui-text-muted);
  border-color: color-mix(in oklch, var(--ui-primary) 40%, var(--ui-border));
}

.stopped-retry:disabled {
  opacity: 0.5;
  cursor: default;
}

/* "Report this build" — quiet by default; only reads as a warning affordance on
   hover, since it's the one action here that flags something as broken. */
.report-build-btn {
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

.report-build-btn:hover {
  color: var(--ui-error);
}

/* "Went well" — the positive counterpart, same quiet-by-default treatment but
   reading as a confirmation (primary) on hover/liked instead of a warning. */
.like-build-btn {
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

.like-build-btn:hover:not(:disabled) {
  color: var(--ui-primary);
}

.like-build-btn.is-liked {
  color: var(--ui-primary);
}

.like-build-btn:disabled {
  cursor: default;
}

/* User-bubble meta actions — same quiet treatment as like/report under assistant turns. */
.user-msg-action {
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

.user-msg-action:hover:not(:disabled) {
  color: var(--ui-primary);
}

.user-msg-action:disabled {
  opacity: 0.5;
  cursor: default;
}

/* Git-style "Widget updated" chip button */
.version-chip {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  border-radius: 0.375rem;
  background: color-mix(in oklch, var(--ui-primary) 12%, transparent);
  padding: 0.15rem 0.4rem;
  font-size: 10px;
  font-weight: 550;
  color: var(--ui-primary);
  cursor: pointer;
  transition: background 0.15s;
}

.version-chip:hover {
  background: color-mix(in oklch, var(--ui-primary) 22%, transparent);
}

.version-chip-id {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  opacity: 0.85;
}

.version-chip-time {
  color: var(--ui-text-dimmed);
  font-weight: 450;
}

/* Grow the composer into the build stage while busy, settle it back to the user's
   resized height when done. Skipped mid-drag so manual resizing stays instant. */
.composer-box--anim {
  transition:
    height 0.42s cubic-bezier(0.22, 1, 0.36, 1),
    border-color 0.3s ease,
    box-shadow 0.3s ease;
}

/* Mid-build the box is the subject of the panel, so it carries the accent. */
.composer-box--building {
  border-color: color-mix(in oklch, var(--ui-primary) 45%, transparent);
  box-shadow:
    inset 0 0 0 1px color-mix(in oklch, var(--ui-primary) 12%, transparent),
    0 14px 44px -22px color-mix(in oklch, var(--ui-primary) 70%, transparent);
}

/* The stage sits over the (hidden) input and stops above the toolbar, which keeps
   the context chips + Stop button reachable at the foot of the grown box. */
.composer-stage {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  bottom: calc(var(--composer-toolbar-h, 3.25rem) + 0.25rem);
  z-index: 10;
  margin: 0.35rem;
}

/* Composer — input fills the box; toolbar sits inside at the bottom */
.composer-input {
  display: flex;
  height: 100%;
  min-height: 0;
  flex-direction: column;
}

/* Mid-build the textarea is inert — hide it so rotating tips can't peek through
   the toolbar's fade, and the box can collapse to the Stop row alone. */
.composer-input--folded {
  visibility: hidden;
  pointer-events: none;
}

/* The box corners scale with the theme radius (rounded-xl = --ui-radius * 3)
   — insets must scale with them or the text, toggles and send button sink
   into the curves. Current values are the floor. The shell clips; keep the
   textarea square so a second radius can't fight the overflow mask. */
/* The bottom inset tracks the toolbar's measured height (--composer-toolbar-h),
   because a wrapped row of context chips makes it taller than the button row
   alone — a fixed inset would let the text slide under the chips. */
.composer-input :deep(textarea) {
  height: 100%;
  min-height: 100%;
  border: none;
  border-radius: 0;
  background: transparent;
  padding: 0.75rem max(0.75rem, calc(var(--ui-radius) * 1.2))
    max(3.25rem, calc(var(--composer-toolbar-h, 3.25rem) + 0.5rem));
}

.composer-input :deep(textarea:focus) {
  outline: none;
}

.composer-input :deep(.absolute.inset-0) {
  padding: 0.75rem max(0.75rem, calc(var(--ui-radius) * 1.2))
    max(3.25rem, calc(var(--composer-toolbar-h, 3.25rem) + 0.5rem));
}

.composer-toolbar {
  z-index: 20;
  pointer-events: none;
  padding-inline: max(0.625rem, calc(var(--ui-radius) * 1.05));
  padding-bottom: max(0.5rem, calc(var(--ui-radius) * 0.75));
  /* Parent overflow clips the fill; no bottom radius here — a second curve
     on an opaque foot was reading as square ears outside the green border. */
  background: linear-gradient(
    to top,
    color-mix(in oklch, var(--ui-bg) 92%, transparent) 55%,
    transparent
  );
}

.composer-toolbar > * {
  pointer-events: auto;
}

/* Composer quick-toggle pills */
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
  border-color: color-mix(in oklch, var(--ui-primary) 40%, var(--ui-border));
}

.composer-toggle-on {
  border-color: color-mix(in oklch, var(--ui-primary) 55%, transparent);
  background: color-mix(in oklch, var(--ui-primary) 12%, transparent);
  color: var(--ui-primary);
}

.composer-toggle:disabled {
  opacity: 0.45;
  cursor: default;
}

/* How full the next request is — a ring rather than a number, because the exact figure
   matters far less than which third of the budget the conversation is in. */
.context-badge {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.35rem;
  height: 1.35rem;
  flex-shrink: 0;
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
  flex-shrink: 0;
  transition: color 0.15s, border-color 0.15s, background 0.15s;
}

.context-compact:hover:not(:disabled) {
  color: var(--ui-text-muted);
  border-color: color-mix(in oklch, var(--ui-primary) 40%, var(--ui-border));
}

.context-compact:disabled {
  opacity: 0.45;
  cursor: default;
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

/* The "+" that opens the attach / connections menu — square sibling of the pills. */
.composer-plus {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 9999px;
  border: 1px solid var(--ui-border);
  background: transparent;
  padding: 0.2rem;
  color: var(--ui-text-dimmed);
  cursor: pointer;
  transition: color 0.15s, background 0.15s, border-color 0.15s;
}

.composer-plus:hover:not(:disabled) {
  color: var(--ui-text-muted);
  border-color: color-mix(in oklch, var(--ui-primary) 40%, var(--ui-border));
}

.composer-plus:disabled {
  opacity: 0.5;
  cursor: default;
}

/* Rows of the "+" popover (attach kinds + the connections step). */
.plus-row {
  display: flex;
  align-items: center;
  gap: 0.45rem;
  border-radius: 0.375rem;
  padding: 0.3rem 0.4rem;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--ui-text-highlighted);
  cursor: pointer;
  transition: background 0.12s;
}

.plus-row:hover {
  background: var(--ui-bg-elevated);
}

.plus-sep {
  height: 1px;
  margin: 0.25rem 0.15rem;
  background: var(--ui-border);
}

.plus-count {
  border-radius: 9999px;
  background: color-mix(in oklch, var(--ui-primary) 15%, transparent);
  padding: 0 0.3rem;
  font-size: 9.5px;
  font-weight: 650;
  color: var(--ui-primary);
}

.plus-back {
  display: flex;
  align-items: center;
  gap: 0.25rem;
  border-radius: 0.375rem;
  padding: 0.2rem 0.3rem;
  font-size: 11px;
  font-weight: 600;
  color: var(--ui-text-muted);
  cursor: pointer;
}

.plus-back:hover {
  background: var(--ui-bg-elevated);
}

/* What the turn carries: one chip per pinned connection / attached file. */
.context-chip {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  border-radius: 9999px;
  border: 1px solid color-mix(in oklch, var(--ui-primary) 30%, var(--ui-border));
  background: color-mix(in oklch, var(--ui-primary) 8%, transparent);
  padding: 0.1rem 0.4rem;
  font-size: 10px;
  font-weight: 550;
  color: var(--ui-text-muted);
  max-width: 100%;
}

.context-chip-x {
  display: inline-flex;
  align-items: center;
  color: var(--ui-text-dimmed);
  cursor: pointer;
  transition: color 0.12s;
}

.context-chip-x:hover {
  color: var(--ui-text-highlighted);
}

.chat-option:disabled {
  opacity: 0.5;
  cursor: default;
}

@media (prefers-reduced-motion: reduce) {
  .chat-caret {
    animation: none;
  }
  .chat-option:hover:not(:disabled) {
    transform: none;
  }
  .composer-box--anim {
    transition: none;
  }
}
</style>
