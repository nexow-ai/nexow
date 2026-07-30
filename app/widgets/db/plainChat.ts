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
import type { WidgetChatAction, WidgetChatMessage } from './index'
import type { TokenUsage } from '~/codegen/usage'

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
  if (raw.kind !== 'connector' && raw.kind !== 'web-search' && raw.kind !== 'writing' && raw.kind !== 'thinking') return null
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
  if (typeof raw.authRequired === 'boolean') message.authRequired = raw.authRequired
  if (typeof raw.aiUnavailable === 'boolean') message.aiUnavailable = raw.aiUnavailable
  const usage = plainUsage(raw.usage)
  if (usage) message.usage = usage
  const durationMs = finiteNumber(raw.durationMs)
  if (durationMs !== undefined) message.durationMs = durationMs

  return message
}

export function plainWidgetChat(chat: WidgetChatMessage[]): WidgetChatMessage[] {
  return chat.map(plainChatMessage).filter((message): message is WidgetChatMessage => !!message)
}
