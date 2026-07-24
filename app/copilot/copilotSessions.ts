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
  /** Cumulative tokens across every turn in this conversation. */
  usage: Ref<TokenUsage>
  /** Reasoning dial captured when the last turn was sent (restored on reopen). */
  reasoningLevel?: CopilotReasoningLevel
  /** Non-null while a turn is in flight; abort() cancels just this conversation. */
  controller: AbortController | null
  /** Set when the conversation is being deleted so its in-flight run's final persist
   *  doesn't resurrect the just-deleted row. */
  discarded?: boolean
}

// The registry itself is a plain Map — its VALUES hold AbortControllers, which break
// when wrapped in a reactive proxy (native objects with internal slots). Reactivity
// the UI needs (which conversations are running) rides on `runningIds` instead, and
// each session's individually-reactive refs drive the live transcript.
const registry = new Map<string, CopilotSession>()

/** Conversation ids with a turn currently in flight. Reactive: the header pulse and
 *  the History running-badge read `.has(id)` / `.size`. */
export const runningIds = reactive(new Set<string>())

export function getSession(id: string): CopilotSession | undefined {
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
      reasoningLevel: seed?.reasoningLevel,
      controller: null
    }
    registry.set(id, s)
  } else if (seed && !s.controller) {
    if (seed.messages) s.messages.value = seed.messages
    if (seed.usage) s.usage.value = seed.usage
    if (seed.reasoningLevel) s.reasoningLevel = seed.reasoningLevel
  }
  return s
}

/** Forget an empty, idle scratch session (an abandoned "New chat" that was never
 *  sent). No-op if the session is running or holds any messages. */
export function dropSessionIfIdle(id: string): void {
  const s = registry.get(id)
  if (s && !s.controller && s.messages.value.length === 0) registry.delete(id)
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

/** Abort every in-flight run and clear the whole registry (account switch / logout). */
export function resetSessions(): void {
  for (const s of registry.values()) s.controller?.abort()
  registry.clear()
  runningIds.clear()
  genChain = Promise.resolve()
}

// ── Widget-generation serialization ─────────────────────────────────────────────
// create_widget / refine_widget drive one shared, ref-bound widgetVersions instance
// (useCopilot deliberately avoids calling composables outside setup). If two
// conversations built widgets at the same time they'd stomp that binding and cross
// their code. The agent loops still run concurrently; only the actual generation step
// is queued, so overlapping builds are serialized instead of corrupted.

let genChain: Promise<unknown> = Promise.resolve()

export function withWidgetGenLock<T>(fn: () => Promise<T>): Promise<T> {
  // Run fn after whatever is queued, regardless of how the previous one settled.
  const run = genChain.then(fn, fn)
  // Keep the chain from ever rejecting (a failed build must not poison the queue).
  genChain = run.then(() => undefined, () => undefined)
  return run
}
