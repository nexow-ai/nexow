// A registry of live Copilot conversations. Each conversation the user has touched —
// the one on screen and every one still running in the background — is a
// CopilotSession here, keyed by its conversation id.
//
// This is what lets multiple conversations run at once. A run writes into its OWN
// session (captured by closure in useCopilot.send), so switching the view to a new
// chat, or reopening another thread from History, never interrupts the work in
// flight: the widget keeps building, the transcript keeps growing, and it stays in
// History because it was persisted at send time.
//
// The composable exposes the ACTIVE session's refs as its `messages`/`status`/… view,
// so every existing consumer sees the same shape it always did.
//
// State lives at module scope (single client-side singleton, like the old single
// `controller`); `runningIds` is a reactive Set so the header pulse and the History
// "running" badge update as runs start and settle. Sessions are never touched during
// SSR (useCopilot guards every entry point with import.meta.client).

import { reactive, ref, type Ref } from 'vue'
import { zeroUsage, type TokenUsage } from '~/codegen/usage'
import type { CopilotReasoningLevel } from '~/copilot/copilotContract'
import type { CopilotMessage, CopilotStatus } from './copilotTypes'

export interface CopilotSession {
  id: string
  /** The canonical transcript — the run mutates this in place as it streams. */
  messages: Ref<CopilotMessage[]>
  status: Ref<CopilotStatus>
  /** Cumulative tokens across every turn in this conversation. This is SPEND, not
   *  context — each round re-counts the prefix it re-sent. See contextTokens. */
  usage: Ref<TokenUsage>
  /**
   * Measured size of the last request's prompt (system + history), in tokens — taken
   * from the FIRST round of the last turn, which is the only round whose input is
   * exactly the conversation as it then stood.
   *
   * Zero means "never measured" (a thread restored from storage, or one just
   * compacted); the composer badge falls back to estimating the whole transcript.
   */
  contextTokens: Ref<number>
  /** How many leading messages `contextTokens` accounts for. Everything from this
   *  index on is estimated and added, so the badge keeps moving between sends. */
  contextAt: Ref<number>
  /** Reasoning dial captured when the last turn was sent (restored on reopen). */
  reasoningLevel?: CopilotReasoningLevel
  /** AI-generated title for this conversation (from its opening message), once it
   *  resolves — persistSession prefers this over the raw first-line truncation. Unset
   *  while the naming call is in flight or hasn't been tried yet. */
  aiTitle?: string
  /** Non-null while a turn is in flight; abort() cancels just this conversation. */
  controller: AbortController | null
  /**
   * The durable server run this conversation's current turn is executing as (see
   * ~/copilot/copilotRun.ts) — set while this tab is attached to it AND while it only
   * mirrors it (another device sent it, or this tab's stream dropped). A session with
   * no controller but a remoteRunId is legitimately mid-turn: the lock is not leaked.
   */
  remoteRunId?: string | null
  /** Set when the conversation is being deleted so its in-flight run's final persist
   *  doesn't resurrect the just-deleted row. */
  discarded?: boolean
  /** Invalidates pre-flight work when Stop is pressed before a controller exists. */
  stopEpoch?: number
}

// The registry itself is a plain Map — its VALUES hold AbortControllers, which break
// when wrapped in a reactive proxy (native objects with internal slots). Reactivity
// the UI needs (which conversations are running) rides on `runningIds` instead, and
// each session's individually-reactive refs drive the live transcript.
const registry = new Map<string, CopilotSession>()

/** Conversation ids with a turn currently in flight. Reactive: the header pulse and
 *  the History running-badge read `.has(id)` / `.size`. */
export const runningIds = reactive(new Set<string>())

// MEMBERSHIP of the plain Map has to be reactive too, or a reader that resolved to
// "no session yet" is stuck with that answer forever. The panel hits this on every
// reload that restores an activeId: `messages`/`status` evaluate during the first
// render, before hydrate() (async) or the first send has put the session in the
// registry, so they touch NO session ref — their only dependency is `activeId`, which
// doesn't change when the session later appears. The transcript then grows into a ref
// nothing is watching and the panel stays frozen on the empty state while every send
// runs underneath it. Bumping this on add/remove — and reading it in getSession — is
// what re-runs those computeds once the session exists.
const rev = ref(0)

export function getSession(id: string): CopilotSession | undefined {
  // Read (don't write) the revision so callers inside an effect re-run when the
  // registry's membership changes.
  void rev.value
  return registry.get(id)
}

/** Get or create the session for `id`. When `seed` is provided and the session is
 *  idle (no run in flight), its transcript/usage are refreshed from it — used to
 *  hydrate from storage and to adopt a remote update. A running session is never
 *  overwritten. */
export function ensureSession(
  id: string,
  seed?: { messages?: CopilotMessage[], usage?: TokenUsage, reasoningLevel?: CopilotReasoningLevel }
): CopilotSession {
  let s = registry.get(id)
  if (!s) {
    s = {
      id,
      messages: ref(seed?.messages ?? []),
      status: ref<CopilotStatus>('ready'),
      usage: ref(seed?.usage ?? zeroUsage()),
      contextTokens: ref(0),
      contextAt: ref(0),
      reasoningLevel: seed?.reasoningLevel,
      controller: null
    }
    registry.set(id, s)
    rev.value++
  } else if (seed && !s.controller) {
    if (seed.messages) {
      s.messages.value = seed.messages
      // A transcript swapped in wholesale (storage hydrate, remote adopt) invalidates
      // the measurement — it was taken against a different array.
      s.contextTokens.value = 0
      s.contextAt.value = 0
    }
    if (seed.usage) s.usage.value = seed.usage
    if (seed.reasoningLevel) s.reasoningLevel = seed.reasoningLevel
  }
  return s
}

/** Every live session — for reconciliation passes over the whole registry. */
export function allSessions(): CopilotSession[] {
  void rev.value
  return [...registry.values()]
}

/** Forget an empty, idle scratch session (an abandoned "New chat" that was never
 *  sent). No-op if the session is running or holds any messages. */
export function dropSessionIfIdle(id: string): void {
  const s = registry.get(id)
  if (s && !s.controller && !s.remoteRunId && s.messages.value.length === 0) {
    registry.delete(id)
    rev.value++
  }
}

export function isSessionRunning(id: string): boolean {
  return runningIds.has(id)
}

export function markRunning(id: string): void {
  runningIds.add(id)
}

export function markStopped(id: string): void {
  runningIds.delete(id)
}

/**
 * Abort every in-flight run but KEEP the conversations — App Lock's hook.
 *
 * Not resetSessions(): a lock must stop the app acting on the user's behalf, not
 * throw away what they were working on. Each run's own catch tests `signal.aborted`,
 * keeps the partial assistant turn, marks it done and persists it, so this is the
 * Stop button pressed on every conversation at once. Nothing resumes on unlock —
 * the truncated turn is there to read, re-send or regenerate.
 *
 * No `rev` bump: the registry is unchanged and each session's own refs carry the
 * status change to the UI.
 */
export function abortAllRuns(): void {
  for (const s of registry.values()) s.controller?.abort()
}

/** Abort every in-flight run and clear the whole registry (account switch / logout). */
export function resetSessions(): void {
  abortAllRuns()
  registry.clear()
  runningIds.clear()
  rev.value++
}
