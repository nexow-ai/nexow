// Copilot — a real, agentic AI assistant that runs entirely in the browser with the
// user's own Anthropic key (private/BYOK, like the Agents test chat). It streams its
// reasoning, searches the web (Anthropic's native web_search server tool), and calls
// the app's REAL capabilities — connections, widgets, trading — via a tool loop.
//
// Every step it takes is recorded on the assistant turn as an ordered timeline of
// CopilotEvents (reasoning, each search, each tool/connection/action, the answer),
// which the UI renders as a GitHub-thread-style terminal. Conversations persist to
// IndexedDB so the History tab can reopen them.
//
// This is the conversation store; the transport is the pure runCopilotAgentLoop and
// the tool surface is copilotTools — both DOM-free and unit-tested. State is shared
// module-wide via useState so the header button, the widget context menu
// ("Send image/data to Copilot") and the panel all drive one conversation.

import { getCurrentInstance } from 'vue'
import { getWidgetState } from '~/widgets/db'
import { PROVIDERS, defaultProviderFor } from '~/connections'
import { useWidgetCapture } from '~/composables/widgets/useWidgetCapture'
import { useConnections } from '~/composables/connections/useConnections'
import { useDashboards } from '~/composables/widgets/useDashboards'
import { useWidgetVersions } from '~/composables/widgets/useWidgetVersions'
import { useWidgetGeneration } from '~/composables/codegen/useWidgetGeneration'
import { useWidgetView } from '~/composables/widgets/useWidgetView'
import { useOrderConfirm } from '~/composables/widgets/useOrderConfirm'
import { useLinks } from '~/composables/links/useLinks'
import { activeLinkCode } from '~/widgets/db/linkDb'
import { useApiKey, createBrowserAnthropic } from '~/composables/codegen/useApiKey'
import { ensurePlatformAiWhenSignedIn } from '~/composables/codegen/useAiProviderPrompt'
import { createPlatformAnthropic } from '~/copilot/copilotPlatformClient'
import { cachedSystem } from '~/codegen/config'
import { addUsage, zeroUsage, type TokenUsage } from '~/codegen/usage'
import { InsufficientCreditsError, AuthRequiredError, AiUnavailableError, isProviderOutOfFunds } from '~/codegen/credits'
import { recordUsage } from '~/composables/account/useUsage'
import { useCredits } from '~/composables/account/useCredits'
import { notify } from '~/utils/notify'
import {
  buildCopilotSystemPrompt,
  COPILOT_MAX_ROUNDS,
  COPILOT_MAX_TOKENS,
  copilotTuningFor,
  DEFAULT_COPILOT_MODEL,
  isCopilotModel,
  type CopilotModelId
} from '~/copilot/copilotContract'
import { runCopilotAgentLoop, type AnthropicLike, type LoopEvent } from '~/copilot/copilotAgentLoop'
import {
  COPILOT_SERVER_TOOLS,
  copilotClientTools,
  copilotToolKind,
  copilotToolTitle,
  makeCopilotExecutor,
  type CopilotProviderCard,
  type CopilotToolDeps
} from '~/copilot/copilotTools'
import {
  assistantText,
  copilotUid,
  type CopilotAttachment,
  type CopilotConversation,
  type CopilotEvent,
  type CopilotMessage,
  type CopilotPart,
  type CopilotStatus
} from '~/copilot/copilotTypes'
import { listConversations, getConversation, saveConversation, deleteConversation } from '~/copilot/copilotDb'
import { useCopilotPrefs } from '~/composables/copilot/useCopilotPrefs'
import { registerCollectionApplier } from '~/sync/replicator'

// Re-export the shared types so existing imports (`~/composables/copilot/useCopilot`)
// keep working.
export type { CopilotAttachment, CopilotPart, CopilotMessage, CopilotEvent, CopilotStatus }

// Module-level so stop() from any component instance aborts the same in-flight run.
let controller: AbortController | null = null
// Debounced-persist timer + hydration guard, kept out of reactive state.
let persistTimer: ReturnType<typeof setTimeout> | null = null
let hydrated = false
// One remote-applier registration per tab (the replicator keeps one per collection).
let remoteApplierRegistered = false

/** Allow Copilot history to reload after an account switch. */
export function resetCopilotHydration(): void {
  hydrated = false
}

/** Turn a widget/group title into a safe file base name. */
function slug(title: string | undefined, fallback: string): string {
  const base = (title ?? '').trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '')
  return base || fallback
}

// Cap an inlined data attachment so a huge JSON/CSV never blows the request.
const MAX_DATA_INLINE = 20000

export function useCopilot() {
  // Instance-safe translator: this composable is also invoked OUTSIDE component
  // setup — rehydrateWorkspace() calls it during the reload-free account-switch /
  // add-account boot, from an async continuation with no current instance, where
  // vue-i18n's useI18n() throws "Must be called at the top of a `setup` function"
  // (that error, surfaced verbatim on the boot screen, was the add-account crash).
  // The app has no component-local messages, so the global scope is identical.
  const t = getCurrentInstance()
    ? useI18n().t
    : (useNuxtApp().$i18n as { t: (key: string, named?: Record<string, unknown>) => string }).t
  const { copilotOpen, copilotTab } = useCopilotPanel()
  const { apiKey, hasKey, mode, whenHydrated } = useApiKey()
  const auth = useAuth()
  const credits = useCredits()
  const capture = useWidgetCapture()
  const dashboards = useDashboards()
  const widgetView = useWidgetView()
  const orderConfirm = useOrderConfirm()
  const linksStore = useLinks()
  const conns = useConnections()
  const { prefs: copilotPrefs, setReasoning } = useCopilotPrefs()

  // The Copilot's own model preference (independent of the codegen model).
  const model = usePersistedStringState<CopilotModelId>('nexow-copilot-model', DEFAULT_COPILOT_MODEL, isCopilotModel)

  // A ref-driven widget-versions instance so create_widget can generate into a
  // freshly-added widget without calling a composable outside setup.
  const createWidgetId = ref('')
  const widgetVersions = useWidgetVersions(() => createWidgetId.value)

  // Shared conversation state.
  const messages = useState<CopilotMessage[]>('nexow-copilot-messages', () => [])
  const status = useState<CopilotStatus>('nexow-copilot-status', () => 'ready')
  const pending = useState<CopilotAttachment[]>('nexow-copilot-pending', () => [])
  // History: the saved conversation list + the active thread id.
  const conversations = useState<CopilotConversation[]>('nexow-copilot-conversations', () => [])
  const activeId = usePersistedNullableStringState('nexow-copilot-active')
  const sessionUsage = useState<TokenUsage>('nexow-copilot-session-usage', () => zeroUsage())

  const isEmpty = computed(() => messages.value.length === 0)
  const isStreaming = computed(() => status.value === 'streaming' || status.value === 'submitted')

  // ── Hydration + persistence ──────────────────────────────────────────────

  async function hydrate() {
    if (!import.meta.client || hydrated) return
    hydrated = true
    try {
      conversations.value = await listConversations()
      if (activeId.value && messages.value.length === 0) {
        const c = await getConversation(activeId.value)
        if (c) {
          messages.value = c.messages
          sessionUsage.value = c.usage ?? zeroUsage()
          if (c.reasoningLevel) setReasoning(c.reasoningLevel)
        }
      }
    } catch (err) {
      console.warn('[nexow] could not load Copilot history', err)
    }
  }
  void hydrate()

  // Cloud mode: another device's conversation writes land in the doc cache via the
  // realtime feed. Refresh the History list, and adopt the open thread's remote
  // version when it changed — but never mid-run (a streaming turn owns the
  // transcript; its own persist flushes over the remote row anyway).
  if (import.meta.client && !remoteApplierRegistered) {
    remoteApplierRegistered = true
    registerCollectionApplier('copilot', (ids) => {
      if (!hydrated) return
      void listConversations()
        .then((list) => {
          conversations.value = list
        })
        .catch(() => {})
      if (activeId.value && ids.includes(activeId.value) && !isStreaming.value) {
        void getConversation(activeId.value)
          .then((c) => {
            // A remote DELETE of the open thread leaves the in-memory transcript
            // alone (it becomes an unsaved working copy — nothing is destroyed).
            if (!c) return
            messages.value = c.messages
            sessionUsage.value = c.usage ?? zeroUsage()
          })
          .catch(() => {})
      }
    })
  }

  if (import.meta.client) {
    watch(() => copilotPrefs.value.reasoningLevel, () => {
      if (messages.value.length > 0) schedulePersist()
    })
  }

  function schedulePersist() {
    if (!import.meta.client) return
    if (persistTimer) clearTimeout(persistTimer)
    persistTimer = setTimeout(() => {
      persistTimer = null
      void persistNow()
    }, 600)
  }

  async function persistNow() {
    if (!import.meta.client || messages.value.length === 0) return
    if (!activeId.value) activeId.value = copilotUid()
    const firstUser = messages.value.find((m) => m.role === 'user')
    const titleSrc = firstUser?.parts?.find((p): p is Extract<CopilotPart, { type: 'text' }> => p.type === 'text')?.text
    const title = (titleSrc?.trim() || t('copilot.untitled')).slice(0, 60)
    const now = Date.now()
    const existing = conversations.value.find((c) => c.id === activeId.value)
    const conv: CopilotConversation = {
      id: activeId.value,
      title,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      messages: messages.value,
      reasoningLevel: copilotPrefs.value.reasoningLevel,
      usage: sessionUsage.value
    }
    await saveConversation(conv)
    conversations.value = [conv, ...conversations.value.filter((c) => c.id !== conv.id)]
  }

  // ── Attachments (unchanged behaviour) ────────────────────────────────────

  function open() {
    copilotOpen.value = true
  }
  function addAttachment(att: CopilotAttachment) {
    pending.value = [...pending.value, att]
  }
  function removeAttachment(id: string) {
    pending.value = pending.value.filter((a) => a.id !== id)
  }
  function clearPending() {
    pending.value = []
  }

  function readFile(file: File, as: 'dataURL' | 'text'): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result ?? ''))
      reader.onerror = () => reject(reader.error ?? new Error('Read failed'))
      if (as === 'dataURL') reader.readAsDataURL(file)
      else reader.readAsText(file)
    })
  }

  async function attachFiles(files: FileList | File[]) {
    for (const file of Array.from(files)) {
      try {
        const isImage = file.type.startsWith('image/')
        const url = await readFile(file, 'dataURL')
        if (isImage) {
          addAttachment({ id: copilotUid(), kind: 'image', name: file.name, mediaType: file.type || 'image/png', url, size: file.size, source: t('copilot.upload') })
        } else {
          const text = await readFile(file, 'text')
          addAttachment({ id: copilotUid(), kind: 'data', name: file.name, mediaType: file.type || 'text/plain', url, text, size: file.size, source: t('copilot.upload') })
        }
      } catch {
        notify({ level: 'error', title: t('copilot.attachError', { name: file.name }) })
      }
    }
  }

  // ── Building the Anthropic request ───────────────────────────────────────

  /** Map the transcript to Anthropic message params. User turns carry multimodal
   *  content (text + images + inlined data); assistant turns carry their answer text. */
  function buildHistory(upto: CopilotMessage[]): Array<{ role: 'user' | 'assistant', content: unknown }> {
    const out: Array<{ role: 'user' | 'assistant', content: unknown }> = []
    for (const m of upto) {
      if (m.role === 'user') {
        const blocks: unknown[] = []
        for (const part of m.parts ?? []) {
          if (part.type === 'text') {
            if (part.text.trim()) blocks.push({ type: 'text', text: part.text })
          } else {
            const att = part.attachment
            if (att.kind === 'image') {
              const comma = att.url.indexOf(',')
              const data = comma >= 0 ? att.url.slice(comma + 1) : att.url
              blocks.push({ type: 'image', source: { type: 'base64', media_type: att.mediaType || 'image/png', data } })
            } else {
              const bodyText = (att.text ?? '').slice(0, MAX_DATA_INLINE)
              blocks.push({ type: 'text', text: `Attached file ${att.name} (${att.mediaType}):\n${bodyText}` })
            }
          }
        }
        if (blocks.length) out.push({ role: 'user', content: blocks })
      } else {
        const text = assistantText(m)
        if (text && m.status !== 'error') out.push({ role: 'assistant', content: text })
      }
    }
    return out
  }

  function toCopilotProviderCards(): CopilotProviderCard[] {
    return conns.providerInfo().map((c) => ({
      id: c.id,
      name: c.name,
      connected: c.connected,
      description: c.description,
      capabilities: {
        data: c.capabilities?.data ?? false,
        account: c.capabilities?.account ?? false,
        trading: c.capabilities?.trading ?? false,
        query: c.capabilities?.query ?? false,
        vector: c.capabilities?.vector ?? false,
        social: c.capabilities?.social ?? false
      },
      spec: c.spec
    }))
  }

  function connectionsSummary(): string {
    const cards = toCopilotProviderCards().filter((c) => c.connected)
    if (!cards.length) return ''
    return cards.map((c) => `- ${c.id} (${c.name}): ${Object.entries(c.capabilities).filter(([, v]) => v).map(([k]) => k).join(', ')}`).join('\n')
  }
  function widgetsSummary(): string {
    const widgets = dashboards.activeDashboard.value?.widgets ?? []
    if (!widgets.length) return ''
    return widgets.map((w) => `- ${w.id}: ${w.title}`).join('\n')
  }

  function buildDeps(): CopilotToolDeps {
    return {
      providerInfo: toCopilotProviderCards,
      runtimeConnFor: (venueId, opts) => conns.runtimeConnFor(venueId, opts),
      providers: PROVIDERS,
      connectedVenueIds: () => Array.from(new Set(Object.values(conns.connections.value).map((c) => c.venueId))),
      defaultProviderFor,
      listWidgets: () => (dashboards.activeDashboard.value?.widgets ?? []).map((w) => ({
        id: w.id,
        title: w.title,
        geom: w.groupId ? undefined : { fx: w.fx, fy: w.fy, fw: w.fw, fh: w.fh }
      })),
      getWidgetState,
      arrangeWidgets: (items) => dashboards.arrangeWidgets(items, dashboards.activeDashboard.value?.id),
      listLinks: async () => {
        await linksStore.load()
        return linksStore.links.value.map((l) => ({
          id: l.id,
          title: l.title,
          sourceWidgetId: l.sourceWidgetId,
          targetWidgetId: l.targetWidgetId,
          bidirectional: l.bidirectional,
          enabled: l.enabled,
          hasCode: !!activeLinkCode(l)
        }))
      },
      linkWidgets: async (sourceWidgetId, targetWidgetId, opts) => {
        // Links may span screens: validate against every screen's widgets.
        const all = dashboards.dashboards.value.flatMap((d) => d.widgets)
        for (const id of [sourceWidgetId, targetWidgetId]) {
          if (!all.some((w) => w.id === id)) throw new Error(`No widget with id ${id} — check the ids with list_widgets.`)
        }
        const link = await linksStore.create({
          sourceWidgetId,
          targetWidgetId,
          bidirectional: opts.bidirectional,
          title: opts.title
        })
        // A link without generated code routes nothing — generation is the point.
        const generated = await linksStore.generate(link.id, opts.prompt)
        if (!generated?.savedVersion) {
          const reason = linksStore.error.value?.trim()
          await linksStore.remove(link.id).catch(() => {})
          throw new Error(reason ? `Link generation failed: ${reason}` : 'Link generation did not produce code')
        }
        if (!opts.title) {
          const auto = await linksStore.generateTitle(opts.prompt).catch(() => '')
          if (auto) await linksStore.rename(link.id, auto)
        }
        return { id: link.id, title: linksStore.get(link.id)?.title ?? link.title }
      },
      listScreens: () => {
        const activeId = dashboards.activeDashboard.value?.id
        return dashboards.dashboards.value.map((d) => ({
          id: d.id,
          name: d.name,
          active: d.id === activeId,
          widgetCount: d.widgets.length
        }))
      },
      createScreen: (name) => {
        const d = dashboards.addDashboard()
        if (name) dashboards.renameDashboard(d.id, name)
        return { id: d.id, name: name || d.name }
      },
      switchScreen: (idOrName) => {
        const list = dashboards.dashboards.value
        const needle = idOrName.trim().toLowerCase()
        const d = list.find((d) => d.id === idOrName) ?? list.find((d) => d.name.trim().toLowerCase() === needle)
        if (!d) throw new Error(`No screen "${idOrName}". Screens: ${list.map((s) => `"${s.name}"`).join(', ')}.`)
        dashboards.setActive(d.id)
        return { id: d.id, name: d.name }
      },
      createWidget: async (prompt, title, size) => {
        const text = prompt.trim()
        if (!text) throw new Error('A widget prompt is required')
        const d = dashboards.activeDashboard.value
        if (!d) throw new Error('No active dashboard to add a widget to')
        const before = new Set(d.widgets.map((w) => w.id))
        const added = dashboards.addWidget(d.id, { size })
        if (!added) throw new Error('Could not add a widget to the current dashboard')
        const created = [...d.widgets].reverse().find((w) => !before.has(w.id))
        if (!created) throw new Error('Could not create the widget')
        createWidgetId.value = created.id
        await widgetVersions.refresh()
        if (title) dashboards.updateWidget(d.id, created.id, { title })
        else {
          const auto = await widgetVersions.generateTitle(text).catch(() => '')
          if (auto) dashboards.updateWidget(d.id, created.id, { title: auto })
        }
        const generated = await widgetVersions.generate(text)
        if (!generated?.savedVersion) {
          const reason = widgetVersions.error.value?.trim()
          dashboards.removeWidget(d.id, created.id)
          createWidgetId.value = ''
          await widgetVersions.refresh().catch(() => '')
          throw new Error(reason ? `Widget generation failed: ${reason}` : 'Widget generation did not produce code')
        }
        // The shared widgetVersions instance is bound to Copilot's dynamic ref. Its
        // DB writes use the current id, but its generation signal was created before
        // that id existed. Bump the real widget's signal so WidgetView reloads and
        // flips from the empty shell to the rendered result.
        useWidgetGeneration(created.id).revision.value++
        widgetView.set(created.id, 'ui')
        return { id: created.id, title: d.widgets.find((w) => w.id === created.id)?.title ?? created.title }
      },
      refineWidget: async (widgetId, prompt) => {
        const text = prompt.trim()
        if (!text) throw new Error('A refine prompt is required')
        const all = dashboards.dashboards.value.flatMap((d) => d.widgets)
        const target = all.find((w) => w.id === widgetId)
        if (!target) throw new Error(`No widget with id ${widgetId} — check the ids with list_widgets.`)
        // Rebind the shared generation instance to this widget so generate() sees
        // its active version as previousCode (the regular refine path).
        createWidgetId.value = widgetId
        await widgetVersions.refresh()
        const generated = await widgetVersions.generate(text)
        if (!generated?.savedVersion) {
          const reason = widgetVersions.error.value?.trim()
          throw new Error(reason ? `Widget refine failed: ${reason}` : 'Widget refine did not produce code')
        }
        useWidgetGeneration(widgetId).revision.value++
        widgetView.set(widgetId, 'ui')
        return { id: widgetId, title: target.title }
      },
      requestOrderConfirm: (req) => orderConfirm.requestOrderConfirm(req)
    }
  }

  // ── The send / stream / tool loop ────────────────────────────────────────

  /** Live mutation helpers over the last assistant message's timeline. Mutating the
   *  reactive event objects in place (Vue deep reactivity) keeps delta painting
   *  cheap — no whole-array reassignment per token. */
  function makeEventSink(assistantMsgId: string) {
    const liveEvents = () => messages.value.find((m) => m.id === assistantMsgId)?.events
    const byKey = new Map<string, string>() // blockKey/toolUseId → event id

    function push(ev: CopilotEvent) {
      liveEvents()?.push(ev)
    }
    function find(eventId: string): CopilotEvent | undefined {
      return liveEvents()?.find((e) => e.id === eventId)
    }
    function ensureStep(mapKey: string, make: () => CopilotEvent): CopilotEvent | undefined {
      let e = find(byKey.get(mapKey) ?? '')
      if (!e) {
        e = make()
        byKey.set(mapKey, e.id)
        push(e)
      }
      return e
    }

    return function onEvent(ev: LoopEvent) {
      switch (ev.kind) {
        case 'thinking-start': {
          const id = copilotUid()
          byKey.set(ev.blockKey, id)
          push({ id, type: 'thinking', text: '', done: false })
          break
        }
        case 'thinking-delta': {
          const e = find(byKey.get(ev.blockKey) ?? '')
          if (e?.type === 'thinking') e.text += ev.delta
          break
        }
        case 'thinking-stop': {
          const e = find(byKey.get(ev.blockKey) ?? '')
          if (e?.type === 'thinking') e.done = true
          break
        }
        case 'text-start': {
          const id = copilotUid()
          byKey.set(ev.blockKey, id)
          push({ id, type: 'text', text: '', done: false })
          break
        }
        case 'text-delta': {
          const e = find(byKey.get(ev.blockKey) ?? '')
          if (e?.type === 'text') e.text += ev.delta
          break
        }
        case 'text-stop': {
          const e = find(byKey.get(ev.blockKey) ?? '')
          if (e?.type === 'text') e.done = true
          break
        }
        case 'search-start': {
          const id = copilotUid()
          byKey.set(ev.toolUseId, id)
          push({ id, type: 'search', useId: ev.toolUseId, query: ev.query, status: 'running', startedAt: Date.now() })
          break
        }
        case 'search-result': {
          const e = ensureStep(ev.toolUseId, () => ({ id: copilotUid(), type: 'search', useId: ev.toolUseId, query: ev.query, status: 'running', startedAt: Date.now() }))
          if (e?.type === 'search') {
            e.results = ev.results
            e.error = ev.error
            e.status = ev.error ? 'error' : 'done'
          }
          break
        }
        case 'tool-start': {
          ensureStep(ev.toolUseId, () => ({ id: copilotUid(), type: 'tool', useId: ev.toolUseId, name: ev.name, kind: copilotToolKind(ev.name), title: copilotToolTitle(ev.name), status: 'running', startedAt: Date.now() }))
          break
        }
        case 'tool-run': {
          const e = ensureStep(ev.toolUseId, () => ({ id: copilotUid(), type: 'tool', useId: ev.toolUseId, name: ev.name, kind: copilotToolKind(ev.name), title: copilotToolTitle(ev.name), status: 'running', startedAt: Date.now() }))
          if (e?.type === 'tool') e.input = ev.input
          break
        }
        case 'tool-result': {
          const e = find(byKey.get(ev.toolUseId) ?? '')
          if (e?.type === 'tool') {
            e.resultText = ev.result.content
            e.meta = ev.result.meta
            e.status = ev.result.isError ? 'error' : 'done'
            e.durationMs = Date.now() - e.startedAt
          }
          break
        }
        case 'refusal': {
          push({ id: copilotUid(), type: 'refusal', text: ev.explanation })
          break
        }
      }
    }
  }

  function setAssistantStatus(id: string, s: CopilotMessage['status']) {
    const m = messages.value.find((mm) => mm.id === id)
    if (m) m.status = s
  }

  function authGateMessage(): CopilotMessage {
    return {
      id: copilotUid(),
      role: 'assistant',
      events: [{ id: copilotUid(), type: 'auth_gate' }],
      status: 'error',
      createdAt: Date.now()
    }
  }

  /** Submit the composer: text + any staged attachments, then run the agent loop. */
  async function send(text: string) {
    const body = text.trim()
    if ((!body && pending.value.length === 0) || isStreaming.value) return

    await whenHydrated()
    await ensurePlatformAiWhenSignedIn()

    const parts: CopilotPart[] = [
      ...pending.value.map((attachment): CopilotPart => ({ type: 'attachment', attachment })),
      ...(body ? [{ type: 'text', text: body } as CopilotPart] : [])
    ]
    const userMsg: CopilotMessage = { id: copilotUid(), role: 'user', parts, createdAt: Date.now() }

    // Platform mode needs a session; private/BYOK mode needs the user's key.
    const needsAuthGate =
      (mode.value === 'platform' && !auth.isAuthenticated.value)
      || (mode.value === 'private' && !hasKey.value)
    if (needsAuthGate) {
      messages.value = [...messages.value, userMsg, authGateMessage()]
      status.value = 'error'
      clearPending()
      return
    }

    const assistantMsg: CopilotMessage = { id: copilotUid(), role: 'assistant', events: [], status: 'running', createdAt: Date.now() }
    messages.value = [...messages.value, userMsg, assistantMsg]
    clearPending()
    status.value = 'streaming'

    const history = buildHistory(messages.value.filter((m) => m.id !== assistantMsg.id))
    const onEvent = makeEventSink(assistantMsg.id)

    controller = new AbortController()
    let usage = zeroUsage()
    // Wall-clock for the WHOLE turn (every round of the tool loop) — what the user
    // actually waits, shown next to the tokens it spent.
    const startedAt = Date.now()
    await conns.ensureLoaded().catch(() => {})

    try {
      // Private mode → browser-direct with the user's key; platform mode → the
      // credit-gated Nexow proxy adapter. Both satisfy the same loop client contract.
      const client = mode.value === 'platform'
        ? createPlatformAnthropic()
        : await createBrowserAnthropic(apiKey.value)
      const system = cachedSystem(buildCopilotSystemPrompt({
        connectionsSummary: connectionsSummary(),
        widgetsSummary: widgetsSummary(),
        tradingEnabled: copilotPrefs.value.connectorsEnabled && copilotPrefs.value.tradingEnabled
      }))
      // Model-aware: Haiku 4.5 rejects `effort` and adaptive thinking outright.
      const tuning = copilotTuningFor(model.value, copilotPrefs.value.reasoningLevel)
      const serverTools = copilotPrefs.value.webSearch ? COPILOT_SERVER_TOOLS : []
      const clientTools = copilotClientTools({
        connectors: copilotPrefs.value.connectorsEnabled,
        widgets: copilotPrefs.value.widgetsEnabled,
        trading: copilotPrefs.value.tradingEnabled
      })
      await runCopilotAgentLoop({
        client: client as unknown as AnthropicLike,
        model: model.value,
        maxTokens: COPILOT_MAX_TOKENS,
        thinking: tuning.thinking,
        outputConfig: tuning.outputConfig,
        system,
        messages: history,
        serverTools,
        clientTools: clientTools,
        executeTool: makeCopilotExecutor(buildDeps()),
        onEvent,
        onUsage: (u) => { usage = addUsage(usage, u) },
        maxRounds: COPILOT_MAX_ROUNDS,
        signal: controller.signal
      })
      setAssistantStatus(assistantMsg.id, 'done')
      status.value = 'ready'
    } catch (err) {
      if (controller?.signal.aborted) {
        setAssistantStatus(assistantMsg.id, 'done')
        status.value = 'ready'
      } else if (err instanceof InsufficientCreditsError) {
        // Platform mode, out of credits: point to the top-up / upgrade path.
        messages.value.find((m) => m.id === assistantMsg.id)?.events?.push({ id: copilotUid(), type: 'error', message: t('copilot.needCreditsInline') })
        setAssistantStatus(assistantMsg.id, 'error')
        status.value = 'error'
      } else if (err instanceof AuthRequiredError) {
        messages.value.find((m) => m.id === assistantMsg.id)?.events?.push({ id: copilotUid(), type: 'auth_gate' })
        setAssistantStatus(assistantMsg.id, 'error')
        status.value = 'error'
      } else if (isProviderOutOfFunds(err)) {
        // BYOK mode: the key is the USER's, so their own Anthropic account is empty.
        // Here the provider is right — just say it in words, not as a raw 400 blob.
        messages.value.find((m) => m.id === assistantMsg.id)?.events?.push({ id: copilotUid(), type: 'error', message: t('copilot.ownKeyOutOfCreditsInline') })
        setAssistantStatus(assistantMsg.id, 'error')
        status.value = 'error'
      } else if (err instanceof AiUnavailableError) {
        // The PROVIDER is down / out of funds / rate-limiting — not the user's problem
        // and not their credits (nothing was charged). Say so plainly instead of
        // relaying "your credit balance is too low", which means the operator's account.
        const key = err.rateLimited ? 'copilot.aiRateLimitedInline' : 'copilot.aiUnavailableInline'
        messages.value.find((m) => m.id === assistantMsg.id)?.events?.push({ id: copilotUid(), type: 'error', message: t(key) })
        setAssistantStatus(assistantMsg.id, 'error')
        status.value = 'error'
      } else {
        const msg = err instanceof Error ? err.message : String(err)
        messages.value.find((m) => m.id === assistantMsg.id)?.events?.push({ id: copilotUid(), type: 'error', message: t('copilot.error', { msg }) })
        setAssistantStatus(assistantMsg.id, 'error')
        status.value = 'error'
      }
    } finally {
      controller = null
      // Platform mode just settled credits server-side — sync the displayed balance.
      if (mode.value === 'platform') credits.refresh()
      // Stamp the turn's cost onto the message here, not on the success path: a turn
      // that errored or was stopped mid-flight still spent the tokens it spent.
      const turn = messages.value.find((m) => m.id === assistantMsg.id)
      if (turn) {
        turn.durationMs = Date.now() - startedAt
        if (usage.inputTokens + usage.outputTokens > 0) turn.usage = usage
      }
      if (usage.inputTokens + usage.outputTokens > 0) {
        sessionUsage.value = addUsage(sessionUsage.value, usage)
        void recordUsage({ kind: 'copilot', mode: mode.value, model: model.value, label: body || t('copilot.untitled'), usage })
      }
      schedulePersist()
    }
  }

  /** Cancel the in-flight run. */
  function stop() {
    controller?.abort()
  }

  /** Re-run the last user turn (drops a trailing assistant turn first). */
  async function regenerate() {
    if (isStreaming.value) return
    const last = messages.value[messages.value.length - 1]
    let prompt = ''
    if (last?.role === 'assistant') {
      const prevUser = messages.value[messages.value.length - 2]
      prompt = prevUser?.parts?.find((p): p is Extract<CopilotPart, { type: 'text' }> => p.type === 'text')?.text ?? ''
      messages.value = messages.value.slice(0, -1)
    }
    if (prompt) await send(prompt)
  }

  // ── Conversations (History) ──────────────────────────────────────────────

  /** Start a fresh thread (the current one is already saved in History). */
  function newChat() {
    stop()
    messages.value = []
    pending.value = []
    status.value = 'ready'
    activeId.value = null
    sessionUsage.value = zeroUsage()
    copilotTab.value = 'chat'
  }
  // Header "clear chat" button starts a new thread (history is preserved).
  const clearConversation = newChat

  async function loadConversations() {
    if (!import.meta.client) return
    conversations.value = await listConversations()
  }

  async function openConversation(id: string) {
    stop()
    const c = await getConversation(id)
    if (!c) return
    messages.value = c.messages
    activeId.value = id
    sessionUsage.value = c.usage ?? zeroUsage()
    if (c.reasoningLevel) setReasoning(c.reasoningLevel)
    status.value = 'ready'
    copilotTab.value = 'chat'
  }

  async function deleteConversationById(id: string) {
    await deleteConversation(id)
    conversations.value = conversations.value.filter((c) => c.id !== id)
    if (activeId.value === id) newChat()
  }

  // ── Widget context-menu entry points (unchanged) ─────────────────────────

  function stageImage(opts: { dataUrl: string, title?: string, fallback?: string }) {
    open()
    addAttachment({ id: copilotUid(), kind: 'image', name: `${slug(opts.title, opts.fallback ?? 'widget')}.png`, mediaType: 'image/png', url: opts.dataUrl, size: Math.round((opts.dataUrl.length * 3) / 4), source: opts.title })
    notify({ level: 'success', title: t('copilot.attachedImage', { name: opts.title || t('copilot.widget') }) })
  }

  async function sendWidgetImage(widget: { id: string, title?: string }) {
    open()
    try {
      const { dataUrl } = await capture.snapshotWidget({ id: widget.id })
      stageImage({ dataUrl, title: widget.title })
    } catch {
      notify({ level: 'error', title: t('copilot.sendError') })
    }
  }

  async function sendWidgetData(widget: { id: string, title?: string }) {
    open()
    try {
      const state = await getWidgetState(widget.id).catch(() => ({}))
      const payload = { widget: { id: widget.id, title: widget.title ?? '' }, state }
      const json = JSON.stringify(payload, null, 2)
      addAttachment({ id: copilotUid(), kind: 'data', name: `${slug(widget.title, 'widget')}.json`, mediaType: 'application/json', url: `data:application/json;charset=utf-8,${encodeURIComponent(json)}`, text: json, size: json.length, source: widget.title })
      notify({ level: 'success', title: t('copilot.attachedData', { name: widget.title || t('copilot.widget') }) })
    } catch {
      notify({ level: 'error', title: t('copilot.sendError') })
    }
  }

  /** Re-read Copilot prefs + history after an account switch. */
  async function reloadFromStorage(): Promise<void> {
    if (!import.meta.client) return
    messages.value = []
    status.value = 'ready'
    pending.value = []
    conversations.value = []
    sessionUsage.value = zeroUsage()
    const savedActive = localStorage.getItem('nexow-copilot-active')
    activeId.value = savedActive || null
    hydrated = false
    await hydrate()
  }

  return {
    messages,
    status,
    pending,
    isEmpty,
    isStreaming,
    model,
    copilotPrefs,
    conversations,
    activeId,
    sessionUsage,
    open,
    addAttachment,
    removeAttachment,
    clearPending,
    attachFiles,
    send,
    stop,
    regenerate,
    clearConversation,
    newChat,
    loadConversations,
    openConversation,
    deleteConversationById,
    stageImage,
    sendWidgetImage,
    sendWidgetData,
    hasKey,
    reloadFromStorage
  }
}
