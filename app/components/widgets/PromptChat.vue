<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { ContextMenuItem } from '@nuxt/ui'
import type { WidgetChatAction, WidgetChatMessage } from '~/widgets/db'
import type { TokenUsage } from '~/codegen/usage'
import { formatDuration, formatTokens, totalTokens } from '~/codegen/usage'
import { isDefaultWidgetTitle } from '~/composables/widgets/useDashboards'
import { useWidgetChat, BACKGROUND_BUILD_MSG_ID } from '~/composables/widgets/useWidgetChat'
import { useWidgetChatPrefs } from '~/composables/widgets/useWidgetChatPrefs'
import { useWidgetBuildState } from '~/composables/widgets/useWidgetBuildJobs'
import { useWidgetView } from '~/composables/widgets/useWidgetView'
import { onStoreChange } from '~/utils/persistence/crossTab'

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
  }>(),
  { disabled: false }
)

const emit = defineEmits<{ rename: [title: string]; 'update:draft': [value: string] }>()

const { t } = useI18n({ useScope: 'global' })
const chat = useWidgetChat(() => props.widgetId)
const { messages, sending, backgroundBuilding, error, history } = chat
const { prefs, toggle, setReasoning } = useWidgetChatPrefs(() => props.widgetId)
const buildState = useWidgetBuildState()
const view = useWidgetView()

const draft = ref('')
// The host (PromptPanel) watches the draft to drive search-before-create —
// matching existing widgets while the user is still describing the new one.
watch(draft, (v) => emit('update:draft', v))
// Plain ref, not useTemplateRef: the latter throws under mountSuspended in tests.
const composer = ref<{ vanishAndSubmit: () => void } | null>(null)
const rootEl = ref<HTMLElement | null>(null)
const naming = ref(false)
// A background (detached, server-side) build counts as busy: one turn at a time.
const busy = computed(() => sending.value || naming.value || backgroundBuilding.value)
const activeVersionId = computed(() => chat.record.value?.activeVersionId ?? null)
const showVersions = ref(false)
// Per-message "reasoning" disclosures the user has expanded.
const openThinking = ref<Set<string>>(new Set())

// How hard the model should think before building — one dial, Fast by default (see
// useWidgetChatPrefs). Mirrors the Copilot's reasoning row.
const reasoningLevels = computed(() => [
  { value: 'fast' as const, icon: 'i-lucide-zap', label: t('widget.chat.reasoning.fast'), hint: t('widget.chat.reasoning.fastHint') },
  { value: 'balanced' as const, icon: 'i-lucide-scale', label: t('widget.chat.reasoning.balanced'), hint: t('widget.chat.reasoning.balancedHint') },
  { value: 'deep' as const, icon: 'i-lucide-brain', label: t('widget.chat.reasoning.deep'), hint: t('widget.chat.reasoning.deepHint') }
])

// Independent of the dial: Anthropic's web_search server tool during a build.
const toggleButtons = computed(() => [
  { key: 'webSearch' as const, icon: 'i-lucide-globe', on: prefs.value.webSearch, label: t('widget.chat.toggles.web'), hint: t('widget.chat.toggles.webHint') }
])

// Hydrate the persisted thread on mount — hydrate() also RECONCILES a stale
// in-memory copy (a background build or another device may have settled turns
// while no panel was mounted).
onMounted(() => { void chat.hydrate() })

// Background-build lifecycle: a job appearing needs the "building…" bubble; a job
// settling needs the thread re-read (the built record lands via replication a beat
// after the job row flips, hence the delayed second pass).
watch(
  () => buildState.value[props.widgetId]?.status,
  (now, prev) => {
    if (now) void chat.hydrate()
    else if (prev) setTimeout(() => { void chat.hydrate() }, 1200)
  }
)

// The widget record changed remotely (cloud replication / another tab) — adopt the
// settled thread if it's newer than what this panel shows.
let unbindWidgetPing: (() => void) | null = null
onMounted(() => {
  unbindWidgetPing = onStoreChange('widgets', (id) => {
    if (id === props.widgetId) void chat.hydrate()
  })
})
onBeforeUnmount(() => {
  unbindWidgetPing?.()
  unbindWidgetPing = null
})

// Auto-scroll the thread as messages arrive / stream.
const threadEl = ref<HTMLElement | null>(null)
async function scrollToEnd() {
  await nextTick()
  const el = threadEl.value
  if (el) el.scrollTop = el.scrollHeight
}
watch(
  () => messages.value.map((m) => `${m.id}:${m.content.length}:${m.pending ? 1 : 0}`).join('|'),
  scrollToEnd
)

async function onSend(text?: string) {
  const msg = (text ?? draft.value).trim()
  if (!msg || busy.value || props.disabled) return
  draft.value = ''

  // Send FIRST: it appends the user turn to the thread synchronously, so the
  // conversation is visible (and survives a click-away) from the very first beat.
  const firstMessage = messages.value.length === 0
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

  await sent
  await scrollToEnd()
}

async function onRetry() {
  await chat.retry()
  await scrollToEnd()
}

// Render a version: restore it as the active version (if it isn't already), then
// flip to the running-widget view so the user SEES the code of that commit.
async function onShowVersion(versionId?: string) {
  if (!versionId) return
  if (versionId !== activeVersionId.value) await chat.restore(versionId)
  view.set(props.widgetId, 'ui')
}

// ── git-style version chip helpers ──
/** A short commit-like id from the version UUID (dashes stripped, first 7 chars). */
function shortId(versionId?: string): string {
  return versionId ? versionId.replace(/-/g, '').slice(0, 7) : ''
}
function shortTime(ts?: number): string {
  if (!ts) return ''
  return new Date(ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

// ── recorded-action rendering ──
function actionIcon(a: WidgetChatAction): string {
  switch (a.kind) {
    case 'connector': return 'i-lucide-plug'
    case 'web-search': return 'i-lucide-globe'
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
    case 'writing':
      return t('widget.chat.action.writing')
    default:
      return t('widget.chat.action.thinking')
  }
}

// The retryable error card comes in three flavors: an interrupted build (the
// page/device closed mid-run — synthesized on hydrate), the AI service being
// unavailable, and a plain transport failure (body = the raw message).
function errorCardIcon(m: WidgetChatMessage): string {
  if (m.interrupted) return 'i-lucide-unplug'
  return m.aiUnavailable ? 'i-lucide-server-off' : 'i-lucide-wifi-off'
}
function errorCardTitle(m: WidgetChatMessage): string {
  if (m.interrupted) return t('widget.chat.interruptedTitle')
  return m.aiUnavailable ? t('widget.chat.aiUnavailableTitle') : t('widget.chat.errorTitle')
}
function errorCardBody(m: WidgetChatMessage): string {
  if (m.interrupted) return t('widget.chat.interruptedBody')
  if (m.aiUnavailable) return t('widget.chat.aiUnavailableBody')
  return m.content
}

function toggleThinking(id: string) {
  const next = new Set(openThinking.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  openThinking.value = next
}

// Widget chat prompt placeholders
const widgetChatPlaceholders = computed(() => [
  'Create a real-time price ticker for AAPL',
  'Build a portfolio tracker with multiple assets',
  'Design a trend analysis dashboard',
  'Make a candlestick chart widget'
])

// Composer height — drag the top edge up/down to give the prompt more room.
const COMPOSER_MIN = 120
const COMPOSER_MAX = 360
const composerHeight = ref(160)
const composerResizing = ref(false)
let resizeStartY = 0
let resizeStartHeight = 0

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
  resizeStartHeight = composerHeight.value
  composerResizing.value = true
  window.addEventListener('pointermove', onComposerResizeMove)
  window.addEventListener('pointerup', stopComposerResize)
  window.addEventListener('pointercancel', stopComposerResize)
}

onBeforeUnmount(stopComposerResize)

// While the model is thinking / responding / creating, the prompt input folds
// away (top → bottom) so only the config toggles and the Stop button remain;
// it springs back to its resized height once the run finishes.
const toolbarEl = ref<HTMLElement | null>(null)
const toolbarHeight = ref(48)
function measureToolbar() {
  if (toolbarEl.value) toolbarHeight.value = toolbarEl.value.offsetHeight
}
const effectiveComposerHeight = computed(() =>
  busy.value ? toolbarHeight.value : composerHeight.value
)

let toolbarObserver: ResizeObserver | null = null
onMounted(() => {
  measureToolbar()
  if (typeof ResizeObserver !== 'undefined' && toolbarEl.value) {
    toolbarObserver = new ResizeObserver(measureToolbar)
    toolbarObserver.observe(toolbarEl.value)
  }
})
onBeforeUnmount(() => toolbarObserver?.disconnect())

// Capture the toolbar's true height the instant before we fold, so a wrapped
// toggle row is never clipped by the collapsed box.
watch(busy, (b) => {
  if (b) measureToolbar()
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

const lastUserMessageId = computed(() => {
  for (let i = messages.value.length - 1; i >= 0; i--) {
    if (messages.value[i]?.role === 'user') return messages.value[i]!.id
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

/** The "12.4s · 3.2k tokens" line under each settled assistant turn — what the reply
 *  cost in time and tokens, so the reasoning toggles carry a visible price tag. Keyed
 *  by message id (turns that predate timing/usage accounting simply have no entry). */
const turnMetaById = computed(() => {
  const out: Record<string, string> = {}
  for (const m of messages.value) {
    if (m.role !== 'assistant' || m.pending || m.error) continue
    const usage = resolveAssistantUsage(m)
    const total = usage ? totalTokens(usage) : 0
    const parts: string[] = []
    if (m.durationMs != null) parts.push(formatDuration(m.durationMs))
    if (total > 0) parts.push(t('widget.chat.tokensUsed', { count: formatTokens(total) }))
    if (parts.length) out[m.id] = parts.join(' · ')
  }
  return out
})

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

async function onEditLastPrompt() {
  const text = chat.editLastPrompt()
  if (!text) return
  draft.value = text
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
      disabled: busy.value || props.disabled,
      onSelect: () => { void onRetry() }
    })
  }

  return [actions]
})
</script>

<template>
  <div ref="rootEl" class="flex h-full min-h-0 flex-col gap-2">
    <!-- Thread -->
    <div ref="threadEl" class="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
      <!-- Empty state -->
      <div
        v-if="!messages.length"
        class="flex h-full min-h-32 flex-col items-center justify-center gap-1.5 px-4 text-center"
      >
        <UIcon name="i-lucide-sparkles" class="size-6 text-primary/70" />
        <p class="text-[13px] font-medium text-highlighted">{{ $t('widget.chat.emptyTitle') }}</p>
        <p class="max-w-[16rem] text-[11px] leading-relaxed text-muted">{{ $t('widget.chat.emptyBody') }}</p>
      </div>

      <template v-for="m in messages" :key="m.id">
        <!-- User bubble -->
        <div v-if="m.role === 'user'" class="flex justify-end">
          <div
            class="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-sm bg-primary/15 px-3 py-1.5 text-[12.5px] leading-relaxed text-highlighted ring-1 ring-primary/20"
            @contextmenu.prevent.stop="onMessageContextMenu($event, m.id)"
          >
            {{ m.content }}
          </div>
        </div>

        <!-- Assistant bubble -->
        <div v-else class="flex flex-col items-start gap-1.5">
          <!-- Auth gate: platform mode without a session -->
          <WidgetsAiGateBanner v-if="m.authRequired" class="w-full" />

          <!-- Friendly error card with a Retry affordance (transient failures) -->
          <div
            v-else-if="m.error && m.retryable"
            class="w-full rounded-2xl rounded-bl-sm border border-error/40 bg-error/10 px-3 py-2 text-[12.5px] leading-relaxed"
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
              :disabled="busy || disabled"
              @click="onRetry"
            >
              {{ $t('widget.chat.retry') }}
            </UButton>
          </div>

          <!-- Live activity while this reply is still streaming with no text yet -->
          <div
            v-else-if="m.pending && !m.content"
            class="w-full rounded-2xl rounded-bl-sm border border-default bg-default/40 p-2.5"
            @contextmenu.prevent.stop="onMessageContextMenu($event, m.id)"
          >
            <!-- Detached build: the turn is running server-side (this device may have
                 reconnected mid-build, or another device started it). Safe to close. -->
            <div v-if="m.id === BACKGROUND_BUILD_MSG_ID" class="flex items-start gap-2">
              <UIcon name="i-lucide-loader-circle" class="mt-0.5 size-3.5 shrink-0 animate-spin text-primary/80" />
              <div class="min-w-0">
                <p class="text-[12.5px] font-medium text-highlighted">{{ t('widget.chat.backgroundBuildingTitle') }}</p>
                <p class="mt-0.5 text-[11px] leading-relaxed text-muted">{{ t('widget.chat.backgroundBuildingBody') }}</p>
              </div>
            </div>
            <WidgetsGenerationActivity v-else :widget-id="widgetId" hide-code />
          </div>

          <!-- The reply text (streams in) -->
          <div
            v-else
            class="max-w-[92%] rounded-2xl rounded-bl-sm border px-3 py-1.5 text-[12.5px] leading-relaxed"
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
            <button
              v-if="m.builtVersion"
              type="button"
              class="version-chip mt-1.5"
              :title="$t('widget.chat.viewVersion')"
              @click="onShowVersion(m.versionId)"
            >
              <UIcon name="i-lucide-check-circle" class="size-3" />
              <span>{{ $t('widget.chat.built') }}</span>
              <span v-if="m.versionId" class="version-chip-id">{{ shortId(m.versionId) }}</span>
              <span v-if="m.builtAt" class="version-chip-time">{{ shortTime(m.builtAt) }}</span>
            </button>
          </div>

          <!-- What this reply cost: wall-clock + tokens -->
          <p
            v-if="turnMetaById[m.id]"
            class="inline-flex items-center gap-1 pl-1 text-[10px] tabular-nums text-dimmed"
          >
            <UIcon name="i-lucide-timer" class="size-3 shrink-0" />
            {{ turnMetaById[m.id] }}
          </p>

          <!-- Quick-reply options -->
          <div v-if="m.options?.length && !m.pending" class="flex flex-wrap gap-1.5">
            <button
              v-for="(opt, i) in m.options"
              :key="i"
              type="button"
              :disabled="busy || disabled"
              class="chat-option"
              @click="onSend(opt)"
            >
              {{ opt }}
            </button>
          </div>
        </div>
      </template>
    </div>

    <p v-if="error && !messages.some((m) => m.error)" class="shrink-0 text-xs text-error">{{ error }}</p>

    <!-- Compact version history (git-style) -->
    <div v-if="history.length" class="shrink-0">
      <button
        type="button"
        class="flex items-center gap-1 text-[11px] font-medium text-muted transition-colors hover:text-highlighted"
        @click="showVersions = !showVersions"
      >
        <UIcon :name="showVersions ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'" class="size-3.5" />
        {{ $t('widget.chat.versions', { count: history.length }) }}
      </button>
      <WidgetsVersionHistory
        v-if="showVersions"
        class="mt-1.5"
        :history="history"
        :active-version-id="activeVersionId"
        @restore="onShowVersion"
      />
    </div>

    <!-- Composer — drag the top edge to resize vertically -->
    <div class="group/composer relative shrink-0 pt-1.5">
      <div
        v-if="!busy"
        class="absolute inset-x-0 top-0 z-10 flex h-3 cursor-row-resize touch-none items-center justify-center"
        role="separator"
        aria-orientation="horizontal"
        :aria-label="$t('widget.chat.resizeComposer')"
        @pointerdown="onComposerResizeStart"
      >
        <UIcon
          name="i-lucide-ellipsis"
          class="size-3.5 text-dimmed opacity-0 transition group-hover/composer:opacity-100"
          :class="composerResizing ? 'opacity-100 text-muted' : ''"
        />
      </div>
      <div
        class="composer-box relative h-full min-h-0 overflow-hidden rounded-xl border border-default bg-default/40 focus-within:border-primary/60"
        :class="{ 'composer-box--anim': !composerResizing }"
        :style="{ height: `${effectiveComposerHeight}px` }"
      >
        <CommonPlaceholdersAndVanishInput
          ref="composer"
          v-model="draft"
          class="composer-input"
          :placeholders="widgetChatPlaceholders"
          :disabled="disabled || busy"
          multiline
          @vanish="(text: string) => onSend(text)"
        />
        <div ref="toolbarEl" class="composer-toolbar absolute inset-x-0 bottom-0 flex items-center justify-between gap-2 pt-6">
          <div class="composer-toggles flex flex-wrap items-center gap-1">
            <!-- How hard to think: one dial, Fast by default -->
            <button
              v-for="level in reasoningLevels"
              :key="level.value"
              type="button"
              class="composer-toggle"
              :class="{ 'composer-toggle-on': prefs.reasoningLevel === level.value }"
              :aria-pressed="prefs.reasoningLevel === level.value"
              :aria-label="level.label"
              :title="`${level.label} — ${level.hint}`"
              @click="setReasoning(level.value)"
            >
              <UIcon :name="level.icon" class="size-3.5" />
              <span class="composer-toggle-label">{{ level.label }}</span>
            </button>

            <span class="composer-toggle-sep" aria-hidden="true" />

            <button
              v-for="b in toggleButtons"
              :key="b.key"
              type="button"
              class="composer-toggle"
              :class="{ 'composer-toggle-on': b.on }"
              :aria-pressed="b.on"
              :aria-label="b.label"
              :title="`${b.label} — ${b.hint}`"
              @click="toggle(b.key)"
            >
              <UIcon :name="b.icon" class="size-3.5" />
              <span class="composer-toggle-label">{{ b.label }}</span>
            </button>
          </div>
          <UButton
            v-if="!sending"
            size="xs"
            color="primary"
            class="shrink-0 gap-1"
            :loading="naming"
            :disabled="!draft.trim() || disabled"
            :aria-label="$t('widget.chat.send')"
            @click="composer?.vanishAndSubmit()"
          >
            <UIcon name="i-lucide-arrow-up" class="size-3.5" />
            <span class="flex items-center gap-0.5">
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
            class="shrink-0"
            :aria-label="$t('widget.stop')"
            @click="chat.stop()"
          />
        </div>
      </div>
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
      <template v-if="menuUsage" #top>
        <div class="px-2.5 py-2 text-[11px] text-dimmed">
          {{ $t('library.versionTokensDetail', {
            input: formatTokens(menuUsage.inputTokens),
            output: formatTokens(menuUsage.outputTokens)
          }) }}
        </div>
      </template>
    </UiContextMenu>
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

.chat-option {
  border-radius: 9999px;
  border: 1px solid color-mix(in oklch, var(--ui-primary) 40%, transparent);
  background: color-mix(in oklch, var(--ui-primary) 10%, transparent);
  padding: 0.2rem 0.7rem;
  font-size: 11px;
  font-weight: 550;
  color: var(--ui-text-highlighted);
  cursor: pointer;
  transition: background 0.15s, transform 0.15s;
}

.chat-option:hover:not(:disabled) {
  background: color-mix(in oklch, var(--ui-primary) 20%, transparent);
  transform: translateY(-1px);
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

/* Fold the input away (top → bottom) while busy, unfold it back when done.
   Skipped mid-drag so manual resizing stays instant. */
.composer-box--anim {
  transition: height 0.28s cubic-bezier(0.22, 1, 0.36, 1);
}

/* Composer — input fills the box; toolbar sits inside at the bottom */
.composer-input {
  display: flex;
  height: 100%;
  min-height: 0;
  flex-direction: column;
}

/* The box corners scale with the theme radius (rounded-xl = --ui-radius * 3,
   up to 3rem on the 'xl' preset) — insets must scale with them or the text,
   toggles and send button sink into the curves. Current values are the floor. */
.composer-input :deep(textarea) {
  height: 100%;
  min-height: 100%;
  border: none;
  border-radius: var(--radius-xl);
  background: transparent;
  padding: 0.75rem max(0.75rem, calc(var(--ui-radius) * 1.2)) 3.25rem;
}

.composer-input :deep(textarea:focus) {
  outline: none;
}

.composer-input :deep(.absolute.inset-0) {
  padding: 0.75rem max(0.75rem, calc(var(--ui-radius) * 1.2)) 3.25rem;
}

.composer-toolbar {
  z-index: 20;
  pointer-events: none;
  padding-inline: max(0.625rem, calc(var(--ui-radius) * 1.05));
  padding-bottom: max(0.5rem, calc(var(--ui-radius) * 0.75));
  border-bottom-left-radius: var(--radius-xl);
  border-bottom-right-radius: var(--radius-xl);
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

/* Divides the reasoning dial from the independent toggles beside it. */
.composer-toggle-sep {
  width: 1px;
  height: 0.85rem;
  margin-inline: 0.15rem;
  background: var(--ui-border);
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
