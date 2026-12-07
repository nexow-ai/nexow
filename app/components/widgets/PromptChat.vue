<script setup lang="ts">
// The conversational widget creator — now a thin host over the CLI transcript
// (WidgetsChatTranscript), the status line and the composer (WidgetsChatComposer).
// It owns what spans them: the chat composable, the draft + prewarm, auto-titling,
// the version rail's jump, the context menu, like/report, and the slash commands'
// context. Thread state is shared per widget id so it survives this panel unmounting
// when a build shows the running widget.
import { computed, nextTick, onBeforeUnmount, onMounted, provide, ref, watch } from 'vue'
import type { ContextMenuItem } from '@nuxt/ui'
import type { WidgetChatMessage, WidgetLogEntry } from '~/widgets/db'
import type { TokenUsage } from '~/codegen/usage'
import { formatTokens } from '~/codegen/usage'
import { CONTEXT_COMPACT_OFFER } from '~/codegen/aiContext'
import { PLAN_BUILD_OPTION } from '~/codegen/widgetPrompt'
import { isDefaultWidgetTitle } from '~/composables/widgets/useDashboards'
import { useWidgetChat } from '~/composables/widgets/useWidgetChat'
import { useWidgetAutoIcon } from '~/composables/widgets/useWidgetAutoIcon'
import { useTurboConsent, useWidgetChatPrefs, type QueueMode } from '~/composables/widgets/useWidgetChatPrefs'
import { useWidgetChatAttachments } from '~/composables/widgets/useWidgetChatAttachments'
import { useWidgetChatFeedback } from '~/composables/widgets/useWidgetChatFeedback'
import { useWidgetBuildLive, useWidgetBuildState } from '~/composables/widgets/useWidgetBuildJobs'
import { useWidgetView } from '~/composables/widgets/useWidgetView'
import { useWidgetEditorTab } from '~/composables/widgets/useWidgetEditorTab'
import { useWidgetVersionPick } from '~/composables/widgets/useWidgetVersionPick'
import { useConnections } from '~/composables/connections/useConnections'
import { getVenue } from '~/connections/connectionCatalog'
import { findPublicApiByPin, isPublicApiPin, loadPublicApiDirectory } from '~/connections/publicApiDirectory'
import { onStoreChange } from '~/utils/persistence/crossTab'
import { notify } from '~/utils/notify'
import { versionFiles } from '~/widgets/files'
import { getActiveVersion } from '~/widgets/db'
import { findAsset, type AssetPointer, type WidgetAsset } from '~/widgets/assets'
import { commitAssetChange } from '~/widgets/assetCommit'
import { WIDGET_FILE_OPENER } from '~/files/opener'
import { ownsAsset } from '~/files/ownership'
import { findCommand, type ChatCommandContext, type ChatMode } from '~/widgets/chatCommands'
import type { ComposerSubmit } from '~/components/widgets/chat/Composer.vue'
import '~/assets/css/widget-chat.css'
import { useWidgetGeneration } from '~/composables/codegen/useWidgetGeneration'
import { registerDraftChecker, type DraftChecker } from '~/widgets/draftCheck'
import { answerBrowserTool, noteWidgetConsoleLog, registerWidgetConsole, unregisterWidgetConsole } from '~/composables/widgets/useWidgetConsole'
import type { WidgetEvalResult } from '~/composables/widgets/useWidgetBridge'

const props = withDefaults(
  defineProps<{
    widgetId: string
    widgetTitle: string
    /** No AI key/credits yet — keep the thread visible but disable the composer. */
    disabled?: boolean
    /** The editor panel owns one rail that stays mounted across Chat / Wires / Code;
     *  when this chat is hosted there, hide the copy inside the conversation column. */
    hideRail?: boolean
  }>(),
  { disabled: false, hideRail: false }
)

const emit = defineEmits<{
  rename: [title: string]
  'update:draft': [value: string]
  'update:jumpableIds': [ids: string[]]
}>()

const { t, locale } = useI18n({ useScope: 'global' })
const chat = useWidgetChat(() => props.widgetId)
const autoIcon = useWidgetAutoIcon()
const { messages, sending, backgroundBuilding, error, history, contextTokens, contextLimit, contextRatio, compacting, queue, mode, notes, editingQueuedId, queueHold } = chat
const { prefs, toggle, setTeam, setQueueMode, toggleReasoning, toggleVenue, setReasoning } = useWidgetChatPrefs(() => props.widgetId)

// ── Turbo: a parallel team, switched on only once its cost is agreed to ──
const turboConsent = useTurboConsent()
/** What the open consent dialog would switch on, or null when it is closed. */
const consentFor = ref<'turbo' | 'queue' | null>(null)
function onToggle(key: 'webSearch' | 'turbo') {
  if (key === 'webSearch') return toggle('webSearch')
  if (prefs.value.team) return setTeam(false)
  if (turboConsent.remembered.value) return setTeam(true)
  consentFor.value = 'turbo'
}
/** Parallel runs the queue as one team turn, so it takes the same consent as Turbo. */
function onQueueMode(next: QueueMode) {
  if (next !== 'parallel' || turboConsent.remembered.value) return setQueueMode(next)
  consentFor.value = 'queue'
}
function onTurboConsent(remember: boolean) {
  if (remember) turboConsent.remember()
  if (consentFor.value === 'queue') setQueueMode('parallel')
  else setTeam(true)
}
const attachments = useWidgetChatAttachments(() => props.widgetId)

// A sent attachment that was saved into the widget opens in the file viewer, from the
// widget's CURRENT files (a later edit of the same file shows the edited one).
const openedFile = ref<WidgetAsset | null>(null)
provide(WIDGET_FILE_OPENER, (path: string) => {
  void getActiveVersion(props.widgetId).then((v) => {
    const asset = v ? findAsset(versionFiles(v), path) : null
    if (asset) openedFile.value = asset
    else notify({ level: 'warn', title: t('files.state.missing'), force: true })
  })
})
async function commitOpenedFile(next: AssetPointer): Promise<string | null> {
  const asset = openedFile.value
  if (!asset) return t('files.state.missing')
  const result = await commitAssetChange(props.widgetId, { put: [{ path: asset.path, pointer: next }] })
  if (!result.error) openedFile.value = { ...asset, pointer: next }
  return result.error
}
const staged = attachments.staged
const buildState = useWidgetBuildState()
const buildLive = useWidgetBuildLive()
// The agent's console (run_js): a hidden REPL frame registered while a turn runs, or
// while a server-side loop is waiting on this tab to run something (the row mirror).
const terminal = ref<{ run: (source: string) => Promise<WidgetEvalResult> } | null>(null)
const pendingConsoleAsk = computed(() => buildState.value[props.widgetId]?.pendingTool ?? null)
const consoleNeeded = computed(() => busy.value || !!pendingConsoleAsk.value)
watch(terminal, (next, prev) => {
  if (prev) unregisterWidgetConsole(props.widgetId)
  if (next) registerWidgetConsole(props.widgetId, { run: (source) => next.run(source) })
})
onBeforeUnmount(() => unregisterWidgetConsole(props.widgetId))
// The builder's dry run of what it just wrote (see ~/widgets/draftCheck).
const draftStage = ref<{ checkDraft: DraftChecker } | null>(null)
let dropDraftChecker = () => {}
watch(draftStage, (stage) => {
  dropDraftChecker()
  dropDraftChecker = stage ? registerDraftChecker(props.widgetId, (files) => stage.checkDraft(files)) : () => {}
})
onBeforeUnmount(() => dropDraftChecker())
function onConsoleLog(entry: WidgetLogEntry) {
  noteWidgetConsoleLog(props.widgetId, entry)
}
watch(pendingConsoleAsk, (ask) => {
  const build = buildState.value[props.widgetId]
  if (!ask || !build) return
  void answerBrowserTool(props.widgetId, { jobId: build.jobId, toolUseId: ask.toolUseId, name: ask.name, input: ask.input })
}, { immediate: true })
const view = useWidgetView()
const editorTab = useWidgetEditorTab()
const versionPick = useWidgetVersionPick()
const feedback = useWidgetChatFeedback(() => props.widgetId)
const { providerInfo } = useConnections()

// Shared + durable per widget (see useWidgetDraft).
const { draft, set: setDraft, hydrate: hydrateDraft, clear: clearDraft } = useWidgetDraft(() => props.widgetId)
watch(draft, (v) => emit('update:draft', v))
let warmTimer: ReturnType<typeof setTimeout> | null = null
watch(draft, (v) => {
  if (warmTimer) clearTimeout(warmTimer)
  warmTimer = setTimeout(() => { void chat.prewarm(v) }, 600)
})
onMounted(() => { void hydrateDraft() })

// Plain refs, not useTemplateRef: the latter throws under mountSuspended in tests.
const transcript = ref<{ scrollToBottom: (b?: ScrollBehavior) => void; scrollToMessage: (id: string) => Promise<boolean>; follow: () => void } | null>(null)
const composer = ref<{ focus: () => void; openAttach: () => void; openConnections: (q?: string) => void } | null>(null)
const rootEl = ref<HTMLElement | null>(null)
const naming = ref(false)
// A background (detached, server-side) build and a fold both count as busy: one turn
// at a time. `naming` deliberately does not (auto-titling is cosmetic).
const busy = computed(() => sending.value || backgroundBuilding.value || compacting.value)
const generation = useWidgetGeneration(props.widgetId)
/** An open reasoning row hosts the status line, so it is not also pinned under the thread. */
const statusInThinking = computed(() => {
  if (!busy.value || compacting.value) return false
  const events = generation.generating.value
    ? generation.events.value
    : (buildLive.value[props.widgetId] ?? buildState.value[props.widgetId]?.events ?? generation.events.value)
  return events.some((e) => e.type === 'thinking' && !e.done && !e.agent)
})

const activeVersionId = computed(() => chat.record.value?.activeVersionId ?? null)
const selectedVersionId = computed(() => chat.selectedVersion.value?.id ?? null)
const ancestry = computed(() => chat.record.value?.ancestry ?? [])
const lineage = computed(() => chat.record.value?.lineage)

// ── the rail's jump-to-its-message affordance ──
const { userId } = useAuth()
const ownsChat = computed(() => {
  const me = userId.value
  return history.value.every((v) => {
    const author = v.provenance?.authorId
    return !author || author === me
  })
})
const buildMessageByVersion = computed(() => {
  const byVersion = new Map<string, string>()
  for (const m of messages.value) {
    if (m.versionId && !byVersion.has(m.versionId)) byVersion.set(m.versionId, m.id)
  }
  return byVersion
})
const jumpableVersionIds = computed(() => (ownsChat.value ? [...buildMessageByVersion.value.keys()] : []))
watch(jumpableVersionIds, (ids) => emit('update:jumpableIds', ids), { immediate: true })
const flashMessageId = ref<string | null>(null)
let flashTimer: ReturnType<typeof setTimeout> | null = null

// ── pinned connections, resolved for the chips and the @ palette ──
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
  return pinnedApiNames.value[id] ?? id.slice(id.indexOf(':') + 1).split('@')[0]!.replace(/-/g, ' ')
}
const pinnedVenues = computed(() =>
  prefs.value.venueIds.map((id) => {
    const venue = getVenue(id)
    return { id, name: pinLabel(id), logoUrl: venue?.logoUrl ?? null, logoFit: (venue?.logoFit ?? 'contain') as 'contain' | 'cover' }
  })
)
/** "@venue" candidates: the connected venues plus whatever is pinned. */
const mentionVenues = computed(() => {
  const out = new Map<string, string>()
  try {
    for (const p of providerInfo()) if (p.connected) out.set(p.id, p.name)
  } catch {
    /* no catalog in a bare harness */
  }
  for (const v of pinnedVenues.value) out.set(v.id, v.name)
  return [...out].map(([id, name]) => ({ id, name }))
})
/** "@file" candidates: the tree the builder is reading. */
const filePaths = computed(() => {
  const v = chat.selectedVersion.value
  return v ? versionFiles(v).map((f) => f.path) : []
})

// ── lifecycle: hydrate + reconcile ──
onMounted(() => {
  if (messages.value.length) transcript.value?.scrollToBottom()
  void chat.hydrate().then(() => transcript.value?.scrollToBottom())
  void chat.refresh()
})
watch(
  () => buildState.value[props.widgetId]?.status,
  (now, prev) => {
    if (now) void chat.hydrate().then(() => transcript.value?.follow())
    else if (prev) {
      setTimeout(() => {
        void chat.hydrate().then(() => transcript.value?.follow())
        void chat.refresh()
      }, 1200)
    }
  }
)
let unbindWidgetPing: (() => void) | null = null
onMounted(() => {
  unbindWidgetPing = onStoreChange('widgets', (id) => {
    if (id === props.widgetId) {
      void chat.hydrate().then(() => transcript.value?.follow())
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

// ── sending ──
async function onSend(payload: ComposerSubmit | string) {
  // Approving a plan by its quick reply leaves plan mode — otherwise the build it asks
  // for would be refused every write.
  if (payload === PLAN_BUILD_OPTION && mode.value === 'plan' && !busy.value) chat.setMode('build')
  const p: ComposerSubmit = typeof payload === 'string'
    ? { text: payload, plan: mode.value === 'plan', mentionedFiles: [], mentionedVenues: [] }
    : payload
  const msg = p.text.trim()
  if (!msg || busy.value || props.disabled) return
  clearDraft()
  // A venue mentioned by name is pinned for the turn, like picking it from the menu.
  for (const id of p.mentionedVenues) if (!prefs.value.venueIds.includes(id)) toggleVenue(id)

  const firstMessage = messages.value.length === 0
  const threadLength = messages.value.length
  const sent = chat.send(msg, { plan: p.plan, mentionedFiles: p.mentionedFiles })

  // Auto-title on the very first message, alongside the build turn.
  if (firstMessage) {
    await chat.refresh()
    if (chat.isFirstPrompt.value && isDefaultWidgetTitle(props.widgetTitle)) {
      naming.value = true
      // One call names the widget AND picks its icon (~/widgets/iconChoice). The icon is
      // only a default: applyAutoIcon never replaces one somebody chose.
      const widgetId = props.widgetId
      const naming$ = chat.generateName
        ? chat.generateName(msg)
        : chat.generateTitle(msg).then((title) => ({ title, icon: null }))
      naming$
        .then(({ title, icon }) => {
          if (title) emit('rename', title)
          if (icon) void autoIcon.apply(widgetId, icon).catch(() => { /* the default picture stands */ })
        })
        .catch(() => { /* cosmetic — the default title stands */ })
        .finally(() => { naming.value = false })
    }
  }

  const result = await sent
  // Give the text back when the turn was refused or stopped before it reached the
  // thread, ahead of anything already in the draft: Stop has put the prompts queued
  // behind it there, and they follow it in the order they were typed.
  if (!result && messages.value.length <= threadLength) setDraft(draft.value.trim() ? `${msg}\n\n${draft.value}` : msg)
  transcript.value?.scrollToBottom()
}

function onEnqueue(payload: ComposerSubmit) {
  const stagedNow = staged.value.slice()
  chat.enqueue({ text: payload.text, plan: payload.plan, mentionedFiles: payload.mentionedFiles, attachments: stagedNow.length ? stagedNow : undefined })
  if (stagedNow.length) attachments.clear()
  clearDraft()
}

/**
 * Esc anywhere in the chat stops the turn — the status line says so — not only while the
 * composer has focus. Reading the reply, clicking a row or the status line itself leaves
 * focus out of the textarea, and Esc then did nothing. The root takes focus on a click
 * (tabindex -1), so keys pressed after one land here. Anything that already used the key
 * (the composer's own Esc, its palette, a queue row's edit) has called preventDefault;
 * popovers teleport out of this tree, so their Esc never arrives.
 */
function onRootKeydown(e: KeyboardEvent) {
  if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || !busy.value) return
  e.preventDefault()
  onStop()
}

/** Stop means STOP — and the prompts queued behind the turn come back to the draft. */
function onStop() {
  const returned = chat.stop()
  naming.value = false
  if (returned.length) {
    const texts = returned.map((q) => q.text).join('\n\n')
    setDraft(draft.value.trim() ? `${draft.value}\n\n${texts}` : texts)
    notify({ level: 'info', source: 'widgets', title: t('widget.chat.cli.queueReturned') })
  }
}

async function onRetry() {
  await chat.retry()
  transcript.value?.scrollToBottom()
}

async function onShowVersion(versionId?: string) {
  if (!versionId) return
  if (versionId !== activeVersionId.value) {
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

async function scrollToVersionMessage(versionId: string): Promise<boolean> {
  const messageId = buildMessageByVersion.value.get(versionId)
  if (!messageId) return false
  const found = await transcript.value?.scrollToMessage(messageId)
  if (!found) return false
  if (flashTimer) clearTimeout(flashTimer)
  flashMessageId.value = messageId
  flashTimer = setTimeout(() => { flashMessageId.value = null }, 1600)
  return true
}
async function onJumpToVersion(versionId: string) {
  onLoadVersion(versionId)
  await scrollToVersionMessage(versionId)
}
/** "Go back to the original": an inherited commit's code, fetched from the widget's public
 *  history, held here as a version (not a commit — nothing forks until it is edited). */
async function onFetchCommit(commit: { lineageId: string; commitId: string }) {
  const { importCommit } = await import('~/composables/widgets/useRepoInstall')
  const version = await importCommit(props.widgetId, commit.lineageId, commit.commitId).catch(() => null)
  if (!version) {
    notify({ level: 'warn', title: t('widget.chat.versionRail.fetchFailed') })
    return
  }
  await chat.refresh()
  chat.select(version.id)
}

function onLoadVersion(versionId: string) {
  if (!history.value.some((v) => v.id === versionId)) {
    notify({ level: 'warn', title: t('widget.chat.versionGone') })
    return
  }
  chat.select(versionId)
}

defineExpose({
  get jumpableVersionIds() {
    return jumpableVersionIds.value
  },
  jumpToVersion: onJumpToVersion
})

function absoluteTime(ts?: number): string {
  if (!ts) return ''
  return new Date(ts).toLocaleString(locale.value, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

/** More than one voice in the thread (a remixed conversation) — show bylines. */
const multiAuthor = computed(() => {
  const seen = new Set<string>()
  for (const m of messages.value) {
    const who = m.author?.id || m.author?.username
    if (who) seen.add(who)
    if (seen.size > 1) return true
  }
  return false
})

// ── context menu ──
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
const menuUsage = computed(() => (menuMessage.value ? usageForMessage(menuMessage.value) : null))
const menuSentAt = computed(() => {
  const m = menuMessage.value
  if (!m || m.role !== 'user' || !m.at) return null
  return absoluteTime(m.at)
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
    useToast().add({ title: t('widget.chat.contextMenu.copied'), color: 'success', duration: 2000 })
  } catch {
    /* clipboard unavailable */
  }
}
async function onEditLastPrompt() {
  const text = chat.editLastPrompt()
  if (!text) return
  setDraft(text)
  await nextTick()
  composer.value?.focus()
}
// ── undo from a message ──
// Removes that message and everything after it, and puts the widget back on the version it
// had before. The user picks what happens to the prompt: gone, back in the composer to edit,
// or sent again right away.
const rewindId = ref<string | null>(null)
async function onRewind(mode: 'remove' | 'edit' | 'redo') {
  const id = rewindId.value
  rewindId.value = null
  if (!id) return
  const result = await chat.rewindTo(id)
  if (!result) return
  if (result.restored) notify({ level: 'info', source: 'widgets', title: t('widget.chat.rewind.restored') })
  if (mode === 'edit') {
    setDraft(result.text)
    await nextTick()
    composer.value?.focus()
  } else if (mode === 'redo') {
    await chat.send(result.text)
    transcript.value?.scrollToBottom()
  }
}

const messageMenuItems = computed<ContextMenuItem[][]>(() => {
  const m = menuMessage.value
  if (!m) return []
  const actions: ContextMenuItem[] = [
    { label: t('widget.chat.contextMenu.copy'), icon: 'i-lucide-copy', disabled: !m.content.trim(), onSelect: () => { void copyMessageContent(m.content) } }
  ]
  if (m.role === 'user' && m.id === lastUserMessageId.value) {
    actions.push({ label: t('widget.chat.contextMenu.edit'), icon: 'i-lucide-pencil', disabled: busy.value || props.disabled, onSelect: () => { void onEditLastPrompt() } })
  }
  if (m.role === 'assistant' && m.error && m.retryable) {
    actions.push({ label: t('widget.chat.retry'), icon: 'i-lucide-rotate-cw', disabled: sending.value || naming.value || props.disabled, onSelect: () => { void onRetry() } })
  }
  return [actions]
})

// ── like / report ──
const reportTargetVersion = computed(() => {
  const id = feedback.reportTarget.value?.versionId
  return id ? history.value.find((v) => v.id === id) ?? null : null
})

// ── compaction ──
const showCompact = computed(() => messages.value.length > 5 && contextRatio.value >= CONTEXT_COMPACT_OFFER)
async function onCompact() {
  if (busy.value) return
  await chat.compactContext()
}

// ── attachments + dictation ──
async function onFiles(files: FileList) {
  const { rejected } = await attachments.addFiles(files)
  if (!rejected.length) return
  const toast = useToast()
  for (const r of rejected) {
    toast.add({ title: t(`widget.chat.attach.reject.${r.reason}`, { name: r.name }), color: 'warning', duration: 4000 })
  }
}
function appendDictated(phrase: string) {
  const current = draft.value
  setDraft(current && !/\s$/.test(current) ? `${current} ${phrase}` : `${current}${phrase}`)
}

// ── slash commands ──
const clearConfirmOpen = ref(false)
let clearResolve: ((ok: boolean) => void) | null = null
function confirmClear(): Promise<boolean> {
  clearConfirmOpen.value = true
  return new Promise((resolve) => { clearResolve = resolve })
}
function settleClear(ok: boolean) {
  clearConfirmOpen.value = false
  clearResolve?.(ok)
  clearResolve = null
}

const commandContext: ChatCommandContext = {
  chat: {
    compact: () => chat.compactContext(),
    reset: () => chat.reset(),
    retry: () => onRetry(),
    stop: () => onStop()
  },
  prefs: { toggle: onToggle, setReasoning, toggleReasoning },
  mode: () => mode.value,
  setMode: (next: ChatMode) => chat.setMode(next),
  ui: {
    openAttach: () => composer.value?.openAttach(),
    openConnections: (q) => composer.value?.openConnections(q),
    setTab: (tab) => {
      view.set(props.widgetId, 'prompt')
      editorTab.set(props.widgetId, tab)
    },
    note: (kind) => {
      if (kind === 'cost') {
        const c = chat.cost.value
        chat.note('cost', t('widget.chat.cli.cost', {
          turns: c.turns,
          input: formatTokens(c.usage.inputTokens),
          output: formatTokens(c.usage.outputTokens),
          cache: formatTokens(c.usage.cacheReadTokens + c.usage.cacheWriteTokens)
        }))
      } else if (kind === 'help') {
        chat.note('help', t('widget.chat.cli.help'))
      }
      void nextTick(() => transcript.value?.scrollToBottom())
    },
    confirm: () => confirmClear()
  }
}
async function onCommand(name: string, arg: string) {
  const command = findCommand(name)
  if (!command) return
  if (name === 'stop' && !busy.value) return
  await command.run(commandContext, arg)
}

// Ideas the empty composer cycles through (Tab copies the visible one into the draft).
// Keys live under widget.chat.placeholders in both locales.
const WIDGET_IDEA_KEYS = [
  // live data
  'weather', 'earthquakes', 'news', 'worldClock', 'transit', 'airQuality', 'sports', 'github', 'space', 'fx',
  'candles', 'portfolio', 'social', 'sql', 'calendar', 'webEmbed', 'video', 'countdown', 'cryptoFear', 'flights',
  'iss', 'launches', 'moon', 'aurora', 'tides', 'planeSpotter', 'shipTracker', 'weatherRadar', 'pollen', 'marsRover', 'exoplanets',
  // markets
  'orderbook', 'heatmapCrypto', 'liquidations', 'whales', 'gasTracker', 'yieldCurve', 'inflation',
  // games
  'snake', 'tetris', 'pong', 'minesweeper', 'game2048', 'wordle', 'sudoku', 'chess', 'flappy', 'breakout', 'typing',
  'memory', 'asteroids', 'rogue', 'tamagotchi', 'idle', 'trivia', 'dice', 'blackjack', 'solitaire', 'bingo', 'spinner',
  // generative art + simulations
  'mandelbrot', 'boids', 'gameOfLife', 'particles', 'lissajous', 'fractalTree', 'sortViz', 'pathfinding', 'shaderToy',
  'matrixRain', 'lavaLamp', 'clockHex', 'pixelArt', 'asciiCam', 'drawing',
  // sound
  'synth', 'drumMachine', 'metronome', 'spectrum', 'tuner', 'soundboard',
  // tools + fun feeds
  'pomodoro', 'habits', 'kanban', 'notes', 'hydration', 'qr', 'translate', 'wordOfDay', 'wikiLive', 'hnTop', 'reddit',
  'xkcd', 'pokedex', 'recipes', 'cocktail'
]
// Shuffled once per mount so every chat opens on a different idea and neighbours don't
// recite the same list in lockstep. Fisher–Yates; the computed only re-translates.
const ideaOrder = (() => {
  const a = [...WIDGET_IDEA_KEYS]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[a[i], a[j]] = [a[j]!, a[i]!]
  }
  return a
})()
const widgetChatPlaceholders = computed(() => ideaOrder.map((k) => t(`widget.chat.placeholders.${k}`)))
</script>

<template>
  <div ref="rootEl" tabindex="-1" class="flex h-full min-h-0 flex-col gap-2 outline-none" @keydown="onRootKeydown">
    <!-- Named container so the version rail (and the transcript's width rules) can
         answer the conversation's width rather than the viewport's. -->
    <div class="chat-row flex min-h-0 flex-1 gap-1.5">
      <div class="chat-col flex min-h-0 min-w-0 flex-1 flex-col gap-1.5 overflow-y-auto">
        <WidgetsChatTranscript
          ref="transcript"
          :widget-id="widgetId"
          :messages="messages"
          :history="history"
          :notes="notes"
          :flash-id="flashMessageId"
          :busy="busy"
          :disabled="disabled"
          :naming="naming"
          :multi-author="multiAuthor"
          :last-user-message-id="lastUserMessageId"
          :liked-ids="feedback.likedMessageIds.value"
          :liking-ids="feedback.likingMessageIds.value"
          :queued="queue.length"
          @send="onSend"
          @retry="onRetry"
          @show-version="onShowVersion"
          @like="(m) => feedback.likeBuild(m, t('widget.chat.like.failed'))"
          @report="feedback.openReportModal"
          @copy="copyMessageContent"
          @edit-last="onEditLastPrompt"
          @rewind="(id: string) => { rewindId = id }"
          @contextmenu="onMessageContextMenu"
          @stop="onStop"
        />

        <p v-if="error && !messages.some((m) => m.error)" class="shrink-0 text-xs text-error">{{ error }}</p>

        <WidgetsChatStatusLine v-if="busy && !statusInThinking" :widget-id="widgetId" :compacting="compacting" :queued="queue.length" @stop="onStop" />
        <WidgetsThumbnailStage v-if="consoleNeeded" ref="draftStage" />
        <WidgetsTerminal v-if="consoleNeeded" ref="terminal" :widget-id="widgetId" :title="widgetTitle" @log="onConsoleLog" />

        <WidgetsChatComposer
          ref="composer"
          v-model:draft="draft"
          :busy="busy"
          :disabled="disabled"
          :mode="mode"
          :queue="queue"
          :queue-editing-id="editingQueuedId"
          :queue-mode="prefs.queueMode"
          :queue-hold="queueHold"
          :file-paths="filePaths"
          :venues="mentionVenues"
          :placeholders="widgetChatPlaceholders"
          :web-search="prefs.webSearch"
          :reasoning-on="prefs.reasoningLevel !== 'fast'"
          :turbo="prefs.team"
          :pinned-venues="pinnedVenues"
          :staged="staged"
          :show-context="messages.length > 0"
          :context-tokens="contextTokens"
          :context-limit="contextLimit"
          :context-ratio="contextRatio"
          :show-compact="showCompact"
          :compacting="compacting"
          @send="onSend"
          @enqueue="onEnqueue"
          @stop="onStop"
          @update:mode="chat.setMode"
          @command="onCommand"
          @toggle="onToggle"
          @toggle-reasoning="toggleReasoning"
          @compact="onCompact"
          @files="onFiles"
          @toggle-venue="toggleVenue"
          @unpin="toggleVenue"
          @remove-attachment="attachments.remove"
          @dictate="appendDictated"
          @dequeue="chat.dequeue"
          @queue-edit="chat.beginEditQueued"
          @queue-save="chat.endEditQueued"
          @queue-cancel="(id: string) => chat.endEditQueued(id)"
          @queue-mode="onQueueMode"
          @queue-resume="chat.resumeQueue"
        />
      </div>

      <WidgetsVersionRail
        v-if="!hideRail && (history.length || ancestry.length)"
        :history="history"
        :ancestry="ancestry"
        :lineage="lineage"
        :active-version-id="activeVersionId"
        :selected-version-id="selectedVersionId"
        :jumpable-ids="jumpableVersionIds"
        :widget-id="widgetId"
        @select="onLoadVersion"
        @jump="onJumpToVersion"
        @fetch="onFetchCommit"
      />
    </div>

    <UiContextMenu :open="menuOpen" :x="menuX" :y="menuY" :items="messageMenuItems" :show-report-bug="false" @close="closeMessageMenu">
      <template v-if="menuUsage || menuSentAt" #top>
        <div class="px-2.5 py-2 text-[11px] text-dimmed">
          <template v-if="menuUsage">
            {{ t('library.versionTokensDetail', { input: formatTokens(menuUsage.inputTokens), output: formatTokens(menuUsage.outputTokens) }) }}
          </template>
          <template v-else-if="menuSentAt">
            {{ t('widget.chat.sentAt', { time: menuSentAt }) }}
          </template>
        </div>
      </template>
    </UiContextMenu>

    <WidgetsReportBuildModal
      v-model:open="feedback.reportModalOpen.value"
      :widget-id="widgetId"
      :message-id="feedback.reportTarget.value?.id ?? null"
      :turn-id="feedback.reportTarget.value?.turnId ?? null"
      :version-id="feedback.reportTarget.value?.versionId ?? null"
      :prompt="reportTargetVersion?.prompt ?? null"
      :code="reportTargetVersion?.code ?? null"
      :response="feedback.reportTarget.value?.content ?? null"
      :thinking="feedback.reportTarget.value?.thinking ?? null"
    />

    <LazyFilesFileViewerModal
      v-if="openedFile"
      :pointer="openedFile.pointer"
      :path="openedFile.displayPath"
      :can-edit="ownsAsset(openedFile.pointer)"
      :commit="commitOpenedFile"
      @close="openedFile = null"
    />

    <WidgetsChatTurboConsent
      :open="consentFor !== null"
      :purpose="consentFor ?? 'turbo'"
      @update:open="(open: boolean) => { if (!open) consentFor = null }"
      @confirm="onTurboConsent"
    />

    <UiModal
      :open="rewindId !== null"
      :title="t('widget.chat.rewind.title')"
      :description="t('widget.chat.rewind.body')"
      @update:open="(open: boolean) => { if (!open) rewindId = null }"
    >
      <template #footer>
        <div class="flex w-full flex-wrap justify-end gap-2">
          <UButton :label="t('widget.chat.rewind.cancel')" color="neutral" variant="soft" @click="rewindId = null" />
          <UButton :label="t('widget.chat.rewind.edit')" color="neutral" variant="outline" icon="i-lucide-pencil" @click="onRewind('edit')" />
          <UButton :label="t('widget.chat.rewind.redo')" color="neutral" variant="outline" icon="i-lucide-rotate-cw" @click="onRewind('redo')" />
          <UButton :label="t('widget.chat.rewind.confirm')" color="warning" icon="i-lucide-undo-2" data-testid="rewind-confirm" @click="onRewind('remove')" />
        </div>
      </template>
    </UiModal>

    <UiConfirmModal
      :open="clearConfirmOpen"
      :title="t('widget.chat.cli.clearConfirmTitle')"
      :description="t('widget.chat.cli.clearConfirmBody')"
      :confirm-label="t('widget.chat.cli.clearConfirm')"
      :cancel-label="t('widget.chat.cli.clearCancel')"
      confirm-color="warning"
      confirm-icon="i-lucide-trash-2"
      @update:open="(open: boolean) => { if (!open) settleClear(false) }"
      @confirm="settleClear(true)"
    />
  </div>
</template>

<style scoped>
/* Inline-size only: the row's width is handed down by the panel, but its HEIGHT is
   still negotiated with the composer below it, which block containment would break. */
.chat-row {
  container: widget-chat / inline-size;
}

/* The column's height is assigned by the flex parent, so size containment here
   does not ask the composer to size itself. Descendants read it as cqh to keep
   the field from outgrowing a short widget. */
.chat-col {
  container: widget-chat-col / size;
}

/* Where a rail jump landed. */
:deep(.message-flash) {
  border-radius: 0.5rem;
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

@media (prefers-reduced-motion: reduce) {
  :deep(.message-flash) {
    animation-duration: 0.01s;
    box-shadow: 0 0 0 2px color-mix(in oklch, var(--ui-primary) 40%, transparent);
  }
}

</style>
