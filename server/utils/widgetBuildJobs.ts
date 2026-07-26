// Durable background widget builds — the server half of the widget creator chat.
//
// Every platform-mode chat build turn is recorded as a widget_build_jobs row before
// the response streams (see api/widgets/generate.post.ts). When the browser stays
// connected, the client commits the result exactly as before and the job just flips
// to 'done'. When the browser DISCONNECTS mid-run (tab closed, laptop shut), the
// route requeues the job instead of losing the work, and the widgets:build sweep
// (server/tasks/widgets/build.ts) re-runs the full agentic turn here — detached from
// any client — then persists the outcome straight into the user's replicated
// user_docs widget record. The replicator on each signed-in device picks the row up
// and the built widget simply appears, chat transcript included.
//
// The runner deliberately mirrors the CLIENT turn pipeline (useWidgetAI.chat →
// useWidgetChat.send → useWidgetVersions.commitGeneratedCode → setWidgetChat): same
// tool loop, same sanitizer, same options parsing, same version/chat shapes, same
// pruning caps — so a record written here is indistinguishable from one written by
// a connected client.

import Anthropic from '@anthropic-ai/sdk'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database, Json } from '~/types/database.types'
import type { WidgetChatAction, WidgetChatMessage, WidgetRecord, WidgetVersion } from '~/widgets/db'
import { WIDGET_CHAT_SYSTEM, parseAssistantOptions } from '../../app/codegen/widgetPrompt'
import { runWidgetToolLoop, WIDGET_CHAT_TOOLS, WEB_SEARCH_TOOL, type ChatTurn } from '../../app/codegen/widgetToolLoop'
import { sanitizeCode } from '../../app/codegen/sanitize'
import { venueFromDocPath } from '../../app/codegen/activity'
import { CODEGEN_MAX_TOKENS, DEFAULT_CODEGEN_MODEL, isCodegenModel } from '../../app/codegen/config'
import { addUsage, totalTokens, zeroUsage, type TokenUsage } from '../../app/codegen/usage'
import { MAX_CHAT_MESSAGES, newId, pruneVersions } from '../../app/widgets/db/prune'
import { loadServerDoc } from './connectionDocs'
import { openCreditGateForUser, estimateTokens } from './billing/credits'
import { CODEGEN_TIMEOUT_MS, chatInputChars } from './requestGuards'

type Db = SupabaseClient<Database>
type JobRow = Database['public']['Tables']['widget_build_jobs']['Row']

/** The full chat request, stored on the job so a detached re-run needs nothing from
 *  the client. Mirrors the generate route's chat-mode body. */
export interface WidgetBuildPayload {
  /** The conversation as sent; the current turn carries content blocks when the
   *  user attached files, so a detached re-run still sees the same screenshot. */
  messages: ChatTurn[]
  docIndex?: { id: string; name: string; paths: string[] }[]
  fast?: boolean
  deep?: boolean
  webSearch?: boolean
  model?: string
  /** Ledger label (the raw user message, capped). */
  label?: string
  /** The raw user message of this turn, uncapped — becomes the version prompt and
   *  (if the client's send-time persist never flushed) the user chat turn. */
  userText?: string
}

const MAX_DOC_CHARS = 16000

// The route holds the job lease for the attached run; the sweep re-leases per
// attempt. Must comfortably exceed CODEGEN_TIMEOUT_MS so a live run is never
// double-claimed, while an evicted worker's job is rescued within ~1 minute after
// its timeout would have fired anyway.
export const BUILD_LEASE_MS = CODEGEN_TIMEOUT_MS + 60_000

/** Insert the job row for a starting chat build turn ('running', route-held lease). */
export async function createBuildJob(
  db: Db,
  input: { userId: string; widgetId: string; payload: WidgetBuildPayload }
): Promise<string | null> {
  const { data, error } = await db
    .from('widget_build_jobs')
    .insert({
      user_id: input.userId,
      widget_id: input.widgetId,
      status: 'running',
      payload: input.payload as unknown as Json,
      lease_until: new Date(Date.now() + BUILD_LEASE_MS).toISOString()
    })
    .select('id')
    .single()
  if (error) {
    // Job bookkeeping is durability, not correctness: a jobs-table outage must not
    // block a generation the user is watching. Log loudly and degrade.
    console.error('[widget-build] job insert failed', error)
    return null
  }
  return data?.id ?? null
}

export async function markJobDone(db: Db, jobId: string, versionId?: string | null): Promise<void> {
  const { error } = await db
    .from('widget_build_jobs')
    .update({ status: 'done', phase: 'done', error: null, lease_until: null, version_id: versionId ?? null })
    .eq('id', jobId)
  if (error) console.error('[widget-build] mark done failed', jobId, error)
}

export async function markJobError(db: Db, jobId: string, message: string): Promise<void> {
  const { error } = await db
    .from('widget_build_jobs')
    .update({ status: 'error', phase: 'error', error: message.slice(0, 500), lease_until: null })
    .eq('id', jobId)
  if (error) console.error('[widget-build] mark error failed', jobId, error)
}

/** Client went away mid-run: hand the job to the sweep for a detached re-run. */
export async function requeueJob(db: Db, jobId: string): Promise<void> {
  const { error } = await db
    .from('widget_build_jobs')
    .update({ status: 'queued', lease_until: null })
    .eq('id', jobId)
    // Never requeue a job that already settled (done/error raced the disconnect).
    .eq('status', 'running')
  if (error) console.error('[widget-build] requeue failed', jobId, error)
}

/** Best-effort live phase for cross-device progress (fire-and-forget). */
function pushPhase(db: Db, jobId: string, phase: string): void {
  void db
    .from('widget_build_jobs')
    .update({ phase })
    .eq('id', jobId)
    .then(({ error }) => {
      if (error) console.warn('[widget-build] phase update failed', jobId, error.message)
    })
}

/** Read the user's replicated widget record (user_docs, collection 'widget').
 *  Returns undefined when absent, null when TOMBSTONED (widget was deleted). */
async function readWidgetDoc(db: Db, userId: string, widgetId: string): Promise<WidgetRecord | undefined | null> {
  const { data, error } = await db
    .from('user_docs')
    .select('data, deleted')
    .eq('user_id', userId)
    .eq('collection', 'widget')
    .eq('doc_id', widgetId)
    .maybeSingle()
  if (error) throw new Error(`widget doc read failed: ${error.message}`)
  if (!data) return undefined
  if (data.deleted) return null
  return (data.data ?? undefined) as WidgetRecord | undefined
}

/**
 * Persist a detached build outcome into the replicated widget record: append the
 * version (when the turn built one), ensure the user turn exists (the client's
 * send-time persist usually flushed it, but a fast close can outrun the outbox),
 * and append the settled assistant message. Written with a server origin so every
 * device's replicator treats it as a foreign change and pulls it.
 */
export async function persistBuildResult(
  db: Db,
  args: {
    userId: string
    widgetId: string
    userText: string
    text: string
    code: string | null
    thinking: string
    actions: WidgetChatAction[]
    usage: TokenUsage | null
    durationMs: number
  }
): Promise<{ versionId: string | null }> {
  const existing = await readWidgetDoc(db, args.userId, args.widgetId)
  if (existing === null) throw new Error('widget was deleted')
  const record: WidgetRecord = existing
    ? structuredClone(existing)
    : { widgetId: args.widgetId, versions: [], activeVersionId: null }

  // Version append — mirrors cloudDb.addVersion.
  let version: WidgetVersion | null = null
  if (args.code) {
    version = {
      id: newId(),
      prompt: args.userText || '(chat edit)',
      code: args.code,
      createdAt: Date.now(),
      parentId: record.activeVersionId ?? undefined,
      usage: args.usage ?? undefined
    }
    record.versions = pruneVersions([...record.versions, version], version.id)
    record.activeVersionId = version.id
  }

  // Thread append — mirrors useWidgetChat.send's settled patch + persist.
  const chat: WidgetChatMessage[] = [...(record.chat ?? [])]
  const last = chat[chat.length - 1]
  if (args.userText && (!last || last.role !== 'user' || last.content !== args.userText)) {
    chat.push({ id: newId(), role: 'user', content: args.userText })
  }
  const { content, options } = parseAssistantOptions(args.text)
  chat.push({
    id: newId(),
    role: 'assistant',
    content: content || args.text,
    options: options.length ? options : undefined,
    actions: args.actions.length ? args.actions : undefined,
    thinking: args.thinking.trim() || undefined,
    usage: args.usage && totalTokens(args.usage) > 0 ? args.usage : undefined,
    durationMs: args.durationMs,
    ...(version
      ? { builtVersion: true, versionId: version.id, builtAt: version.createdAt }
      : {})
  })
  record.chat = chat.length > MAX_CHAT_MESSAGES ? chat.slice(chat.length - MAX_CHAT_MESSAGES) : chat

  const { error } = await db.from('user_docs').upsert(
    {
      user_id: args.userId,
      collection: 'widget',
      doc_id: args.widgetId,
      data: record as unknown as Json,
      deleted: false,
      // A non-tab origin: every device's replicator sees a foreign change and pulls.
      origin: 'server:widget-build'
    },
    { onConflict: 'user_id,collection,doc_id' }
  )
  if (error) throw new Error(`widget doc write failed: ${error.message}`)
  return { versionId: version?.id ?? null }
}

/**
 * Re-run one detached job end-to-end: credit gate → the same chat tool loop the
 * route runs → persist the result into user_docs → job 'done'. Throws on failure;
 * the sweep decides between requeue and terminal error by attempt count.
 */
export async function executeBuildJob(db: Db, job: JobRow): Promise<void> {
  const payload = (job.payload ?? {}) as unknown as WidgetBuildPayload
  const messages = Array.isArray(payload.messages) ? payload.messages : []
  if (!messages.length) throw new Error('job payload has no messages')

  // A deleted widget must not be resurrected by a straggler build.
  const doc = await readWidgetDoc(db, job.user_id, job.widget_id)
  if (doc === null) {
    await markJobError(db, job.id, 'widget deleted')
    return
  }

  const config = useRuntimeConfig() as { anthropicApiKey?: string }
  const apiKey = config.anthropicApiKey || process.env.NUXT_ANTHROPIC_API_KEY || process.env.ANTHROPIC_API_KEY
  if (!apiKey) throw new Error('Anthropic API key not configured')

  const model = payload.model && isCodegenModel(payload.model) ? payload.model : DEFAULT_CODEGEN_MODEL
  const inputChars = chatInputChars(messages)
  const label = (payload.label ?? '').trim().slice(0, 200) || 'widget chat'
  const maxRounds = 6 // chat mode (mirror of the route)

  const gate = await openCreditGateForUser(job.user_id, {
    model,
    maxTokens: CODEGEN_MAX_TOKENS,
    inputCap: estimateTokens(inputChars + WIDGET_CHAT_SYSTEM.length),
    rounds: maxRounds,
    kind: 'widget',
    route: 'task:widgets:build'
  })

  const allowed = new Set((payload.docIndex ?? []).flatMap((d) => d.paths ?? []))
  let capturedCode: string | null = null
  const actions: WidgetChatAction[] = []
  const finishAction = (kind: WidgetChatAction['kind'], patch?: Partial<WidgetChatAction>) => {
    for (let i = actions.length - 1; i >= 0; i--) {
      if (actions[i]!.kind === kind && !actions[i]!.done) {
        actions[i] = { ...actions[i]!, done: true, ...patch }
        break
      }
    }
  }

  const executeTool = async (name: string, input: Record<string, unknown>): Promise<string> => {
    if (name === 'write_widget') {
      const code = String((input as { code?: unknown })?.code ?? '')
      if (code.trim()) {
        capturedCode = code
        if (!actions.some((a) => a.kind === 'writing')) actions.push({ kind: 'writing', done: true })
      }
      return 'Widget saved. It is now rendering in the panel. Now tell the user briefly what you built or changed.'
    }
    if (name !== 'get_venue_doc') return `Unknown tool: ${name}`
    const path = String(input?.path ?? '')
    if (!allowed.has(path)) return `Document '${path}' is not available.`
    const text = await loadServerDoc(path)
    if (text == null) return `Document '${path}' not found.`
    return text.length > MAX_DOC_CHARS ? `${text.slice(0, MAX_DOC_CHARS)}\n…(truncated)` : text
  }

  const ac = new AbortController()
  const timeout = setTimeout(() => ac.abort(), CODEGEN_TIMEOUT_MS)
  let usage = zeroUsage()
  let thinking = ''
  let outChars = 0
  const startedAt = Date.now()

  try {
    const text = await runWidgetToolLoop({
      client: new Anthropic({ apiKey }) as never,
      model,
      maxTokens: gate.cappedMaxTokens,
      thinking: !payload.fast,
      effort: payload.deep ? 'high' : undefined,
      serverTools: payload.webSearch ? [WEB_SEARCH_TOOL] : undefined,
      system: WIDGET_CHAT_SYSTEM,
      userContent: '',
      history: messages,
      tools: WIDGET_CHAT_TOOLS,
      maxRounds,
      executeTool,
      signal: ac.signal,
      onDelta: (delta) => { outChars += delta.length },
      onThinking: (delta) => { thinking += delta },
      onPhase: (p) => pushPhase(db, job.id, p),
      onToolStart: ({ name, input }) => {
        if (name === 'get_venue_doc') {
          const path = String((input as { path?: unknown })?.path ?? '')
          actions.push({ kind: 'connector', detail: venueFromDocPath(path).toUpperCase() || path, done: false })
        }
      },
      onToolEnd: ({ name }) => {
        if (name === 'get_venue_doc') finishAction('connector')
      },
      onSearchStart: ({ query }) => actions.push({ kind: 'web-search', detail: query, done: false }),
      onSearchResult: ({ results, error }) => finishAction('web-search', { results: error ? [] : results }),
      onUsage: (u) => { usage = addUsage(usage, u) }
    })
    await gate.finish({ usage, outChars, label })

    const { versionId } = await persistBuildResult(db, {
      userId: job.user_id,
      widgetId: job.widget_id,
      userText: (payload.userText ?? '').trim(),
      text,
      code: capturedCode ? sanitizeCode(capturedCode) : null,
      thinking,
      actions,
      usage: totalTokens(usage) > 0 ? usage : null,
      durationMs: Date.now() - startedAt
    })
    await markJobDone(db, job.id, versionId)
  } catch (err) {
    await gate.finish({ usage, outChars, label })
    throw err
  } finally {
    clearTimeout(timeout)
  }
}
