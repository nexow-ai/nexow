// useBotChat — the bot's build conversation, and the turn loop that commits versions.
//
// The bot half of what WidgetsPromptChat/useWidgetChat is for a widget: you describe a
// change in prose, the model produces one, and the result lands as a COMMIT rather than a
// silent overwrite of the row. The conversation and the history are two views of the same
// sequence of events, which is the property that makes either of them worth reading.
//
// It is much smaller than the widget loop, and the reason is the Cloudflare Workers
// constraint that defines bots (see ~/bots/contract): a bot is a declarative spec chosen
// from a bundled processor catalog, not arbitrary code. There is no tool loop to run, no
// sandbox to lint against, no verifier round — one call to `generateBot`, validated by the
// same `validateSpec` the executor uses, and the turn is either a valid bot or an honest
// refusal. What IS shared is the part the user experiences: a persisted thread, a pending
// bubble, retry on failure, and a version chip on the turn that built something.
//
// ── THE MERGE RULE (the non-obvious part) ──
// `generateBot` returns a BotSpec — the processor, its source and its params. It does NOT
// return the cadence, the delivery targets or the sinks, because the model cannot know
// them: a webhook URL and a database table are the user's, and it has never seen them.
// So a turn does not REPLACE the document, it replaces the document's `spec` and keeps
// everything the user wired by hand. Without that rule, "make it check every 5 minutes
// instead" would have silently unwired a bot's database sink.

import type { ComputedRef, Ref, WritableComputedRef } from 'vue'
import type { Database, Json } from '~/types/database.types'
import type { TokenUsage } from '~/codegen/usage'
import { generateBot } from '~/composables/codegen/useBotAI'
import { AiStreamInterruptedError, AiUnavailableError, InsufficientCreditsError } from '~/codegen/credits'
import { defaultDeliveriesFor, type BotSpec } from '~/bots/contract'
import { useBots } from '~/composables/bots/useBots'
import { useBotConnections } from '~/composables/bots/useBotConnections'
import { useBotVersions } from '~/composables/bots/useBotVersions'
import { serializeBotDoc, docToRowPatch, type BotDoc } from '~/bots/source'
import { isCloudDbProvider } from '~/bots/dbProviders'
import { newId } from '~/widgets/db'

export interface BotChatMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  createdAt: number
  /** The commit this turn produced. Present on assistant turns that built something —
   *  it is what the version chip links to and what the rail jumps back from. */
  versionId?: string | null
  /** A reply still being produced. Never persisted: a pending bubble is a property of
   *  this tab's in-flight request, and one restored from the database would be a claim
   *  about a turn that is not running. */
  pending?: boolean
  error?: boolean
  retryable?: boolean
  usage?: TokenUsage | null
  /** The model declined because the request is outside Tier-1 scope (trading, an
   *  unsupported venue). Not a failure — an answer — so it is not offered a retry. */
  unsupported?: boolean
}

type MessageRow = Database['public']['Tables']['bot_messages']['Row']

const MAX_THREAD = 200

function rowToMessage(r: MessageRow): BotChatMessage {
  const meta = (r.meta ?? {}) as Record<string, unknown>
  return {
    id: r.id,
    role: r.role === 'user' ? 'user' : 'assistant',
    content: r.content,
    createdAt: new Date(r.created_at).getTime(),
    ...(r.version_id ? { versionId: r.version_id } : {}),
    ...(r.usage ? { usage: r.usage as unknown as TokenUsage } : {}),
    ...(meta.error === true ? { error: true } : {}),
    ...(meta.retryable === true ? { retryable: true } : {}),
    ...(meta.unsupported === true ? { unsupported: true } : {})
  }
}

export interface UseBotChat {
  messages: ComputedRef<BotChatMessage[]>
  /** Writable: the composer binds it. Held per bot so switching bots does not carry a
   *  half-typed request onto a different one. */
  draft: WritableComputedRef<string>
  busy: Ref<boolean>
  loaded: ComputedRef<boolean>
  /** Load the persisted thread for the current bot. */
  load(): Promise<void>
  /** Run one turn. Resolves when it has settled (committed, refused, or failed). */
  send(text: string): Promise<void>
  /** Re-run the last user turn, dropping the failed reply it produced. */
  retry(): Promise<void>
  /** Abort the in-flight turn. */
  stop(): void
  /** Drop the whole conversation (the versions it built are untouched). */
  clear(): Promise<void>
}

export function useBotChat(
  botId: () => string | null,
  opts: {
    /** Called when a turn CREATES the bot (first message on an unsaved draft), so the
     *  host can bind its panel to the new row. */
    onCreated?: (id: string) => void
    /** The document a turn starts from when the bot has no history yet — the panel's
     *  working draft. Lets a conversation begin on an unsaved bot the way a widget's does. */
    draftDoc?: () => BotDoc | null
  } = {}
): UseBotChat {
  const supabase = useSupabaseClient<Database>()
  const { userId } = useAuth()
  const { t } = useI18n({ useScope: 'global' })
  const store = useBots()
  const cloud = useBotConnections()
  const versions = useBotVersions(botId)

  // Shared per bot id for the same reason the version list is: the workbench keeps the
  // chat mounted beside the code editor, and a turn started in one must be visible in
  // the other. The empty-string key holds the thread of an unsaved draft.
  const byBot = useState<Record<string, BotChatMessage[]>>('bot-chat', () => ({}))
  const loadedIds = useState<Record<string, boolean>>('bot-chat-loaded', () => ({}))
  const drafts = useState<Record<string, string>>('bot-chat-drafts', () => ({}))
  const busy = ref(false)
  let controller: AbortController | null = null

  /** The thread key. `''` is the unsaved draft's — a bot that does not exist yet still has
   *  a conversation, and it is carried onto the real row the moment one is created. */
  const key = () => botId() ?? ''

  const messages = computed(() => byBot.value[key()] ?? [])
  const loaded = computed(() => !!loadedIds.value[key()])

  const draft = computed({
    get: () => drafts.value[key()] ?? '',
    set: (text: string) => { drafts.value = { ...drafts.value, [key()]: text } }
  })

  function setMessages(id: string, list: BotChatMessage[]) {
    byBot.value = { ...byBot.value, [id]: list.slice(-MAX_THREAD) }
  }

  function patchMessage(id: string, msgId: string, patch: Partial<BotChatMessage>) {
    setMessages(id, (byBot.value[id] ?? []).map((m) => (m.id === msgId ? { ...m, ...patch } : m)))
  }

  async function load(): Promise<void> {
    const id = botId()
    if (!id || !userId.value) return
    const { data, error } = await supabase
      .from('bot_messages')
      .select('*')
      .eq('bot_id', id)
      .order('created_at', { ascending: true })
      .limit(MAX_THREAD)
    if (error) return
    setMessages(id, (data ?? []).map(rowToMessage))
    loadedIds.value = { ...loadedIds.value, [id]: true }
  }

  /** Persist one turn. Best-effort by design: a conversation that failed to save must not
   *  discard the build it is describing — the version is the durable record, the transcript
   *  is the explanation. */
  async function persist(id: string, m: BotChatMessage): Promise<void> {
    if (!userId.value) return
    const meta: Record<string, unknown> = {}
    if (m.error) meta.error = true
    if (m.retryable) meta.retryable = true
    if (m.unsupported) meta.unsupported = true
    try {
      await supabase.from('bot_messages').insert({
        id: m.id,
        bot_id: id,
        user_id: userId.value,
        role: m.role,
        content: m.content.slice(0, 20000),
        version_id: m.versionId ?? null,
        usage: (m.usage ?? null) as unknown as Json,
        meta: meta as unknown as Json
      })
    } catch { /* the version is the durable record; see above */ }
  }

  /**
   * The document a turn produces: the running one with its `spec` swapped for the
   * generated one. See THE MERGE RULE at the top — everything the model cannot know
   * (cadence, delivery targets, sinks) is the user's and survives the turn.
   */
  function mergeSpec(base: BotDoc | null, spec: BotSpec, prompt: string): BotDoc {
    if (base) return { ...base, spec }
    // No base at all — the very first turn on an unsaved bot. Only here does the turn get
    // to choose a cadence and a delivery target, and it picks the processor's defaults.
    return {
      title: prompt.length <= 60 ? prompt : `${spec.processor} · ${spec.source.symbol ?? spec.source.provider}`,
      schedule: '15m',
      spec,
      delivery: defaultDeliveriesFor(spec.processor),
      dbSink: null,
      webhookSink: null
    }
  }

  /** Human-readable failure text. The AI errors carry machine codes as their message
   *  ('ai_unavailable'), which read like a crash when printed verbatim. */
  function failureText(e: unknown): string {
    if (e instanceof InsufficientCreditsError) return t('bots.needCredits')
    if (e instanceof AiUnavailableError || e instanceof AiStreamInterruptedError) return t('bots.aiUnavailable')
    return e instanceof Error ? e.message : t('bots.chat.failed')
  }

  async function runTurn(text: string, userMsg: BotChatMessage): Promise<void> {
    const startId = botId()
    const threadKey = startId ?? ''
    const assistantId = newId()
    setMessages(threadKey, [
      ...(byBot.value[threadKey] ?? []),
      { id: assistantId, role: 'assistant', content: '', createdAt: Date.now(), pending: true }
    ])

    busy.value = true
    controller = new AbortController()
    try {
      // Only broker connections are offered: a database connection is a SINK, and a
      // source picker that listed it would let the model point a bot at a table to read.
      const brokerConns = cloud.connections.value
        .filter((c) => !isCloudDbProvider(c.providerId))
        .map((c) => ({ id: c.id, provider: c.providerId, accountId: c.accountId }))

      const res = await generateBot(text, { connections: brokerConns, signal: controller.signal })

      if (!res.spec) {
        patchMessage(threadKey, assistantId, {
          pending: false,
          content: res.error ?? t('bots.chat.failed'),
          error: true,
          // An out-of-scope request is an ANSWER, not a transient failure — offering
          // Retry would invite the user to ask the same impossible thing again.
          retryable: !res.unsupported,
          ...(res.unsupported ? { unsupported: true } : {}),
          usage: res.usage
        })
        const settled = (byBot.value[threadKey] ?? []).find((m) => m.id === assistantId)
        if (startId && settled) await persist(startId, settled)
        return
      }

      // The bot may not exist yet: the first turn of a conversation on a blank draft
      // CREATES it, the way a widget's first prompt creates the widget. Everything after
      // this point has a row to commit against.
      let id = startId
      const base = id ? versions.activeDoc.value : (opts.draftDoc?.() ?? null)
      const doc = mergeSpec(base, res.spec, text)

      if (!id) {
        const created = await store.create({ ...docToRowPatch(doc), enabled: false })
        id = created.id
        opts.onCreated?.(created.id)
        // Carry the draft thread onto the real bot, then persist it — the conversation
        // that produced the bot is part of its record from its first commit.
        const pre = byBot.value[''] ?? []
        setMessages(id, pre)
        byBot.value = { ...byBot.value, '': [] }
        loadedIds.value = { ...loadedIds.value, [id]: true }
        for (const m of pre) {
          if (m.id !== assistantId) await persist(id, m)
        }
      } else {
        await persist(id, userMsg)
      }

      const commit = await versions.commit({
        prompt: text,
        code: serializeBotDoc(doc),
        origin: 'ai',
        usage: res.usage
      })

      // The turn SUCCEEDED when the bot changed — `applied` — not when the history write
      // did. A commit that could not be recorded still leaves a bot the user asked for,
      // and telling them the turn failed would invite them to run it a second time.
      const content = commit.applied
        ? t('bots.chat.built', { processor: t('bots.proc.' + doc.spec.processor) })
        : (versions.error.value ?? t('bots.chat.failed'))
      patchMessage(id, assistantId, {
        pending: false,
        content,
        versionId: commit.version?.id ?? null,
        usage: res.usage,
        ...(commit.applied ? {} : { error: true, retryable: true })
      })
      const settled = (byBot.value[id] ?? []).find((m) => m.id === assistantId)
      if (settled) await persist(id, settled)
    } catch (e) {
      // An abort is the user pressing Stop, not a failure: drop the empty bubble rather
      // than accusing the run of breaking.
      const aborted = controller?.signal.aborted
      const id = botId() ?? threadKey
      if (aborted) {
        setMessages(id, (byBot.value[id] ?? []).filter((m) => m.id !== assistantId))
        return
      }
      patchMessage(id, assistantId, {
        pending: false,
        content: failureText(e),
        error: true,
        retryable: true
      })
      const settled = (byBot.value[id] ?? []).find((m) => m.id === assistantId)
      if (botId() && settled) await persist(botId()!, settled)
    } finally {
      busy.value = false
      controller = null
    }
  }

  async function send(text: string): Promise<void> {
    const message = text.trim()
    if (!message || busy.value) return
    draft.value = ''
    const threadKey = key()
    const userMsg: BotChatMessage = { id: newId(), role: 'user', content: message, createdAt: Date.now() }
    setMessages(threadKey, [...(byBot.value[threadKey] ?? []), userMsg])
    await runTurn(message, userMsg)
  }

  async function retry(): Promise<void> {
    if (busy.value) return
    const id = key()
    const list = byBot.value[id] ?? []
    const lastUser = [...list].reverse().find((m) => m.role === 'user')
    if (!lastUser) return
    // Drop everything after the turn being retried, in the database as well as on screen:
    // a failed reply that stayed behind would make the transcript read as two attempts
    // where the user made one.
    const cut = list.slice(0, list.indexOf(lastUser) + 1)
    const dropped = list.slice(list.indexOf(lastUser) + 1).map((m) => m.id)
    setMessages(id, cut)
    if (botId() && dropped.length) {
      try { await supabase.from('bot_messages').delete().in('id', dropped) } catch { /* screen is authoritative */ }
    }
    await runTurn(lastUser.content, lastUser)
  }

  function stop(): void {
    controller?.abort()
  }

  async function clear(): Promise<void> {
    const id = botId()
    setMessages(key(), [])
    if (!id) return
    try { await supabase.from('bot_messages').delete().eq('bot_id', id) } catch { /* screen is authoritative */ }
  }

  return { messages, draft, busy, loaded, load, send, retry, stop, clear }
}
