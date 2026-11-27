// Plain-data sanitizers for the widget chat thread — pure code shared by BOTH
// widget-store backends (the IndexedDB driver in ./index.ts and the cloud driver in
// ~/sync/cloudDb.ts), for the same reason pruneVersions lives in ./prune: the cloud
// driver must never import the IndexedDB module (index.ts dispatches INTO cloudDb, so
// that would be a cycle).
//
// Two jobs, both load-bearing:
//  1. Strip Vue reactivity. A thread handed straight to IndexedDB as reactive proxies
//     throws DataCloneError, and one handed to the outbox would serialize proxies.
//  2. Whitelist known fields. Anything not listed here is DROPPED, which is what keeps
//     in-flight transients (`pending`, `pendingSince`) out of the durable record.
//
// This used to live in index.ts and therefore applied to LOCAL writes only — the cloud
// driver (the signed-in default) stored whatever it was handed. Sharing it makes the
// two drivers agree, which is the whole point of the dual-backend seam.
//
// Type-only imports from ./index.ts are erased at build time, so there is no cycle.
import type { WidgetChatAction, WidgetChatAttachment, WidgetChatAuthor, WidgetChatMessage, WidgetChatSummary } from './index'
import type { TokenUsage } from '~/codegen/usage'
import { TURN_EVENT_CAPS, capTurnEvents, type WidgetAgentRole, type WidgetAgentStatus, type WidgetToolMeta, type WidgetTodoItem, type WidgetToolStatus, type WidgetTurnEvent } from '~/codegen/turnEvents'
import { parsePlotSpec } from '~/codegen/replTool'

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function plainStrings(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const strings = value.filter((item): item is string => typeof item === 'string')
  return strings.length ? strings : undefined
}

function plainUsage(value: unknown): TokenUsage | undefined {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as Partial<Record<keyof TokenUsage, unknown>>
  const usage: TokenUsage = {
    inputTokens: Math.max(0, finiteNumber(raw.inputTokens) ?? 0),
    outputTokens: Math.max(0, finiteNumber(raw.outputTokens) ?? 0),
    cacheReadTokens: Math.max(0, finiteNumber(raw.cacheReadTokens) ?? 0),
    cacheWriteTokens: Math.max(0, finiteNumber(raw.cacheWriteTokens) ?? 0)
  }
  return usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheWriteTokens > 0 ? usage : undefined
}

function plainChatAction(value: unknown): WidgetChatAction | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Partial<WidgetChatAction>
  if (raw.kind !== 'connector' && raw.kind !== 'web-search' && raw.kind !== 'api-search' && raw.kind !== 'probe' && raw.kind !== 'writing' && raw.kind !== 'thinking') return null
  const action: WidgetChatAction = { kind: raw.kind }
  if (typeof raw.detail === 'string') action.detail = raw.detail
  if (typeof raw.done === 'boolean') action.done = raw.done
  if (Array.isArray(raw.results)) {
    const results = raw.results
      .map((result) => {
        if (!result || typeof result !== 'object') return null
        const r = result as { title?: unknown; url?: unknown }
        return typeof r.title === 'string' && typeof r.url === 'string'
          ? { title: r.title, url: r.url }
          : null
      })
      .filter((result): result is { title: string; url: string } => !!result)
    if (results.length) action.results = results
  }
  return action
}

/**
 * Attachment METADATA (never bytes). WidgetChatAttachment's own docstring says the
 * metadata is persisted "so the transcript stays honest about what the model was
 * shown" — but this whitelist never listed it, so the chips vanished on reload and the
 * transcript quietly forgot that a screenshot had been part of the ask.
 *
 * The bytes remain deliberately absent: they ride the one request that sends them and
 * are never written into the record (a base64 screenshot would bloat every replication
 * of that widget forever).
 */
function plainChatAttachment(value: unknown): WidgetChatAttachment | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Partial<WidgetChatAttachment>
  if (typeof raw.id !== 'string' || typeof raw.name !== 'string') return null
  if (raw.kind !== 'image' && raw.kind !== 'pdf' && raw.kind !== 'text') return null
  const attachment: WidgetChatAttachment = {
    id: raw.id,
    kind: raw.kind,
    name: raw.name,
    mediaType: typeof raw.mediaType === 'string' ? raw.mediaType : ''
  }
  const size = finiteNumber(raw.size)
  if (size !== undefined) attachment.size = size
  return attachment
}

function plainToolMeta(value: unknown): WidgetToolMeta | undefined {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as Record<string, unknown>
  const meta: WidgetToolMeta = {}
  for (const k of ['lines', 'added', 'removed', 'line', 'replacements', 'status', 'bytes'] as const) {
    const n = finiteNumber(raw[k])
    if (n !== undefined) meta[k] = n
  }
  if (typeof raw.json === 'boolean') meta.json = raw.json
  if (Array.isArray(raw.results)) {
    const results = raw.results
      .map((r) => {
        const x = (r ?? {}) as { title?: unknown; url?: unknown }
        return typeof x.title === 'string' && typeof x.url === 'string' ? { title: x.title, url: x.url } : null
      })
      .filter((r): r is { title: string; url: string } => !!r)
    meta.results = results
  }
  return Object.keys(meta).length ? meta : undefined
}

function plainToolInput(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object') return undefined
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') out[k] = v
  }
  return Object.keys(out).length ? out : undefined
}

const TOOL_STATUSES: WidgetToolStatus[] = ['running', 'done', 'error']
const AGENT_ROLES: WidgetAgentRole[] = ['research', 'review', 'verifier', 'build']
const AGENT_STATUSES: WidgetAgentStatus[] = ['working', 'done', 'failed', 'stopped']
const TODO_STATUSES: WidgetTodoItem['status'][] = ['pending', 'in_progress', 'done']

/**
 * One timeline event, validated field by field. Unknown types are dropped (a newer
 * client may record kinds this build does not know), as are rows missing their
 * identity — a timeline is only useful when every row is well-formed.
 */
function plainTurnEvent(value: unknown): WidgetTurnEvent | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  if (typeof raw.id !== 'string' || !raw.id) return null
  const id = raw.id
  switch (raw.type) {
    case 'text': {
      if (typeof raw.text !== 'string') return null
      const ev: Extract<WidgetTurnEvent, { type: 'text' }> = { id, type: 'text', text: raw.text }
      if (typeof raw.done === 'boolean') ev.done = raw.done
      // Dropping `agent` would turn a subagent's prose into the builder's reply.
      if (typeof raw.agent === 'string' && raw.agent) ev.agent = raw.agent
      if (raw.ack === true) ev.ack = true
      const at = finiteNumber(raw.at)
      if (at !== undefined) ev.at = at
      return ev
    }
    case 'thinking': {
      if (typeof raw.text !== 'string') return null
      const ev: Extract<WidgetTurnEvent, { type: 'thinking' }> = { id, type: 'thinking', text: raw.text }
      if (typeof raw.done === 'boolean') ev.done = raw.done
      if (typeof raw.agent === 'string' && raw.agent) ev.agent = raw.agent
      const ms = finiteNumber(raw.ms)
      if (ms !== undefined) ev.ms = ms
      const at = finiteNumber(raw.at)
      if (at !== undefined) ev.at = at
      return ev
    }
    case 'tool': {
      if (typeof raw.name !== 'string' || !raw.name) return null
      const status = TOOL_STATUSES.includes(raw.status as WidgetToolStatus) ? (raw.status as WidgetToolStatus) : 'done'
      const ev: Extract<WidgetTurnEvent, { type: 'tool' }> = { id, type: 'tool', name: raw.name, status }
      const input = plainToolInput(raw.input)
      if (input) ev.input = input
      if (typeof raw.result === 'string' && raw.result) ev.result = raw.result
      const meta = plainToolMeta(raw.meta)
      if (meta) ev.meta = meta
      const ms = finiteNumber(raw.ms)
      if (ms !== undefined) ev.ms = ms
      if (typeof raw.agent === 'string' && raw.agent) ev.agent = raw.agent
      // What folds a run_agent row into the card it spawned.
      if (typeof raw.spawns === 'string' && raw.spawns) ev.spawns = raw.spawns
      const at = finiteNumber(raw.at)
      if (at !== undefined) ev.at = at
      return ev
    }
    case 'agent': {
      if (!AGENT_ROLES.includes(raw.role as WidgetAgentRole)) return null
      const status = AGENT_STATUSES.includes(raw.status as WidgetAgentStatus) ? (raw.status as WidgetAgentStatus) : 'done'
      const ev: Extract<WidgetTurnEvent, { type: 'agent' }> = { id, type: 'agent', role: raw.role as WidgetAgentRole, status }
      if (typeof raw.title === 'string' && raw.title) ev.title = raw.title
      for (const k of ['count', 'issues', 'tokens', 'ms', 'rounds', 'startedAt', 'firstByteMs'] as const) {
        const n = finiteNumber(raw[k])
        if (n !== undefined) ev[k] = n
      }
      const usage = plainUsage(raw.usage)
      if (usage) ev.usage = usage
      if (typeof raw.model === 'string' && raw.model) ev.model = raw.model
      if (typeof raw.summary === 'string' && raw.summary) ev.summary = raw.summary
      if (typeof raw.team === 'string' && raw.team) ev.team = raw.team
      const files = plainStrings(raw.files)
      if (files) ev.files = files
      return ev
    }
    case 'plan': {
      if (typeof raw.team !== 'string' || !raw.team || typeof raw.title !== 'string' || !Array.isArray(raw.agents)) return null
      const agents = raw.agents
        .map((a) => {
          const x = (a ?? {}) as { id?: unknown; title?: unknown; files?: unknown }
          return typeof x.id === 'string' && x.id && typeof x.title === 'string'
            ? { id: x.id, title: x.title, files: plainStrings(x.files) ?? [] }
            : null
        })
        .filter((a): a is { id: string; title: string; files: string[] } => !!a)
      return { id, type: 'plan', team: raw.team, title: raw.title, agents, at: finiteNumber(raw.at) ?? 0 }
    }
    case 'slice': {
      const n = finiteNumber(raw.n)
      if (n === undefined) return null
      const ev: Extract<WidgetTurnEvent, { type: 'slice' }> = { id, type: 'slice', n }
      if (raw.reason === 'time' || raw.reason === 'resume' || raw.reason === 'retry') ev.reason = raw.reason
      return ev
    }
    case 'todo': {
      if (!Array.isArray(raw.items)) return null
      const items = raw.items
        .map((it) => {
          const x = (it ?? {}) as { text?: unknown; status?: unknown }
          return typeof x.text === 'string' && x.text && TODO_STATUSES.includes(x.status as WidgetTodoItem['status'])
            ? { text: x.text, status: x.status as WidgetTodoItem['status'] }
            : null
        })
        .filter((it): it is WidgetTodoItem => !!it)
      return { id, type: 'todo', items }
    }
    case 'usage': {
      const usage = plainUsage(raw.usage)
      if (!usage) return null
      const ev: Extract<WidgetTurnEvent, { type: 'usage' }> = { id, type: 'usage', round: finiteNumber(raw.round) ?? 0, usage }
      if (typeof raw.agent === 'string' && raw.agent) ev.agent = raw.agent
      return ev
    }
    case 'plot': {
      const spec = parsePlotSpec(raw.spec)
      return spec ? { id, type: 'plot', spec } : null
    }
    case 'interrupted':
      return { id, type: 'interrupted' }
    case 'error': {
      if (typeof raw.message !== 'string') return null
      const ev: Extract<WidgetTurnEvent, { type: 'error' }> = { id, type: 'error', message: raw.message }
      if (typeof raw.code === 'string' && raw.code) ev.code = raw.code
      return ev
    }
    default:
      return null
  }
}

/** The timeline, validated and re-capped (a message that grew past the caps in memory
 *  is cut down here, so the stored doc never exceeds them). */
export function plainTurnEvents(value: unknown): WidgetTurnEvent[] | undefined {
  if (!Array.isArray(value)) return undefined
  const events = value.map(plainTurnEvent).filter((e): e is WidgetTurnEvent => !!e)
  if (!events.length) return undefined
  return capTurnEvents(events).slice(-TURN_EVENT_CAPS.eventsPerMessage)
}

/** The author stamp, dropped entirely when it names nobody. */
function plainChatAuthor(value: unknown): WidgetChatAuthor | undefined {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as Partial<WidgetChatAuthor>
  const author: WidgetChatAuthor = {}
  if (typeof raw.id === 'string' && raw.id) author.id = raw.id
  if (typeof raw.username === 'string' && raw.username) author.username = raw.username
  if (typeof raw.avatarUrl === 'string' && raw.avatarUrl) author.avatarUrl = raw.avatarUrl
  return author.id || author.username ? author : undefined
}

function plainChatSummary(value: unknown): WidgetChatSummary | undefined {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as Partial<WidgetChatSummary>
  const droppedMessages = finiteNumber(raw.droppedMessages)
  if (droppedMessages === undefined || droppedMessages <= 0) return undefined
  const summary: WidgetChatSummary = {
    droppedMessages,
    tokensBefore: finiteNumber(raw.tokensBefore) ?? 0,
    tokensAfter: finiteNumber(raw.tokensAfter) ?? 0,
    at: finiteNumber(raw.at) ?? 0
  }
  if (raw.auto === true) summary.auto = true
  return summary
}

function plainChatMessage(value: unknown): WidgetChatMessage | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Partial<WidgetChatMessage>
  if (typeof raw.id !== 'string') return null
  if (raw.role !== 'user' && raw.role !== 'assistant') return null
  if (typeof raw.content !== 'string') return null

  const message: WidgetChatMessage = {
    id: raw.id,
    role: raw.role,
    content: raw.content
  }

  // Durable: a thread that is ordered but undated cannot say when the widget was built.
  const at = finiteNumber(raw.at)
  if (at !== undefined) message.at = at
  // Durable: a published/remixed thread has to keep naming everyone who spoke in it.
  const author = plainChatAuthor(raw.author)
  if (author) message.author = author
  if (Array.isArray(raw.attachments)) {
    const attachments = raw.attachments
      .map(plainChatAttachment)
      .filter((a): a is WidgetChatAttachment => !!a)
    if (attachments.length) message.attachments = attachments
  }

  const options = plainStrings(raw.options)
  if (options) message.options = options
  // Durable: the picked answer stays checked in the transcript after reload.
  if (typeof raw.selectedOption === 'string' && raw.selectedOption) {
    message.selectedOption = raw.selectedOption
  }
  // Durable: the user needs to see what was wrong after a reload, and the next turn is told.
  const issues = plainStrings(raw.issues)
  if (issues) message.issues = issues
  if (typeof raw.builtVersion === 'boolean') message.builtVersion = raw.builtVersion
  if (typeof raw.versionId === 'string') message.versionId = raw.versionId
  const builtAt = finiteNumber(raw.builtAt)
  if (builtAt !== undefined) message.builtAt = builtAt
  if (Array.isArray(raw.actions)) {
    const actions = raw.actions.map(plainChatAction).filter((a): a is WidgetChatAction => !!a)
    if (actions.length) message.actions = actions
  }
  if (typeof raw.thinking === 'string') message.thinking = raw.thinking
  // Durable: the transcript of what the turn DID, row by row — what the CLI-style
  // thread renders after a reload or on another device. Validated and capped here so a
  // row the renderer cannot understand is dropped rather than stored.
  const events = plainTurnEvents(raw.events)
  if (events) message.events = events
  // Durable: the server's rescue path reads it to avoid re-persisting a turn.
  if (typeof raw.turnId === 'string') message.turnId = raw.turnId
  if (typeof raw.error === 'boolean') message.error = raw.error
  // `retryable` IS durable: it is the only flag the UI keys the Retry affordance on
  // (PromptChat's `m.error && m.retryable` test). Dropping it turned a recoverable
  // failed turn into a dead red bubble after any reload — and because the stored
  // thread then ended on an ASSISTANT message, decorate()'s interrupted-card fallback
  // never fired either, so the turn became unrecoverable from the UI entirely.
  // Only `true` is stored: `false` is the default and carries no information.
  if (raw.retryable === true) message.retryable = true
  // Durable for the same reason: it is what tells the card that Retry CONTINUES the build
  // from its saved work rather than starting the request over.
  if (raw.resumable === true) message.resumable = true
  if (typeof raw.authRequired === 'boolean') message.authRequired = raw.authRequired
  if (typeof raw.aiUnavailable === 'boolean') message.aiUnavailable = raw.aiUnavailable
  // Durable for the same reason as `retryable`: a reload must not turn "you're out of
  // credits" back into "check your connection".
  if (typeof raw.needCredits === 'boolean') message.needCredits = raw.needCredits
  // Durable for the same reason as `retryable`: it is what makes the blank-turn card
  // say WHY it is blank after a reload, instead of decaying to an empty red bubble.
  if (typeof raw.emptyReply === 'boolean') message.emptyReply = raw.emptyReply
  // Durable for the same reason as `needCredits`: a reload must not turn the server's
  // actual reason back into "check your connection". Capped: it is relayed error text.
  if (typeof raw.errorDetail === 'string' && raw.errorDetail.trim()) message.errorDetail = raw.errorDetail.slice(0, 500)
  // Durable too: a reply the user stopped is KEPT, and after a reload the transcript
  // still has to say why it ends mid-sentence — otherwise a half-written answer reads
  // as the model's finished thought.
  if (raw.stopped === true) message.stopped = true
  // Durable: after a reload the transcript must still show which turns the APP sent
  // (auto-repair) rather than presenting them as something the user typed.
  if (raw.auto === true) message.auto = true
  // Durable likewise: a prompt the Copilot sent stays labelled as the Copilot's.
  if (raw.via === 'copilot') message.via = 'copilot'
  const usage = plainUsage(raw.usage)
  if (usage) message.usage = usage
  const durationMs = finiteNumber(raw.durationMs)
  if (durationMs !== undefined) message.durationMs = durationMs
  // Durable: the size of the request this turn was sent as. It is what the context
  // meter reads after a reload — the leading context block is most of a turn and far
  // too expensive to rebuild just to redraw a badge, so if this does not survive the
  // meter has nothing to anchor on until the next send.
  const promptTokens = finiteNumber(raw.promptTokens)
  if (promptTokens !== undefined && promptTokens > 0) message.promptTokens = promptTokens
  // Durable, and load-bearing: without it a compacted thread reloads as a plain user
  // turn containing a summary — the card that explains where the earlier turns went
  // disappears, and the transcript silently reads as if the user wrote it.
  const summary = plainChatSummary(raw.summary)
  if (summary) message.summary = summary

  return message
}

export function plainWidgetChat(chat: WidgetChatMessage[]): WidgetChatMessage[] {
  return chat.map(plainChatMessage).filter((message): message is WidgetChatMessage => !!message)
}

/**
 * Union two copies of the SAME thread without losing a turn from either.
 *
 * Needed wherever a stored conversation meets a live one and the answer must not be
 * "whichever we looked at last". The archive path is the case that bit: closing a widget
 * archives it into the library, and if an entry with identical active code already existed
 * (one is written after every single build), the dedupe returned that entry and the closing
 * widget's thread was dropped — then its record, the only other copy, was deleted. The
 * conversation was destroyed by the ordinary act of closing a widget.
 *
 * Order comes from `base` (the older, already-stored copy), with turns only `incoming` has
 * appended after — which is exactly right when incoming is the same thread grown longer, and
 * lossless when it is merely different. CONTENT comes from `incoming` for ids in both: it is
 * the fresher copy, so a turn that has since settled (options answered, version linked,
 * issues recorded) lands in its settled form.
 */
export function mergeChatThreads(
  base: WidgetChatMessage[] | undefined,
  incoming: WidgetChatMessage[] | undefined,
  cap = Number.POSITIVE_INFINITY
): WidgetChatMessage[] {
  const a = plainWidgetChat(base ?? [])
  const b = plainWidgetChat(incoming ?? [])
  if (!a.length) return cap < b.length ? b.slice(b.length - cap) : b
  if (!b.length) return cap < a.length ? a.slice(a.length - cap) : a

  const fresher = new Map(b.map((m) => [m.id, m]))
  const seen = new Set<string>()
  const out: WidgetChatMessage[] = []
  for (const m of a) {
    if (seen.has(m.id)) continue
    seen.add(m.id)
    out.push(fresher.get(m.id) ?? m)
  }
  for (const m of b) {
    if (seen.has(m.id)) continue
    seen.add(m.id)
    out.push(m)
  }
  // Over the cap it is the OLDEST that go — the recent past is the part that explains
  // the code someone is looking at.
  return out.length > cap ? out.slice(out.length - cap) : out
}
