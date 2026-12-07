// The widget build thread as SHARED, reconcilable state — extracted from
// useWidgetChat so it can be driven from outside a mounted component.
//
// Why this exists: the thread used to be reconcilable only by useWidgetChat.hydrate(),
// which lives in a composable instantiated by WidgetsPromptChat — a component mounted
// only when the widget is ALREADY showing its chat. So on a second device the ordering
// was fatal: the widget box arrives over the layout channel (400-500ms tier) before its
// record arrives over the doc feed (1000ms tier), the box mounts, finds no conversation,
// renders the welcome hero, and nothing ever looked again. The conversation was on the
// device the whole time and invisible until a full page reload.
//
// Reconciling the thread must therefore be reachable from the replication layer itself
// (see app/plugins/widget-applier.client.ts), which cannot instantiate useWidgetChat —
// that composable also pulls in the AI client, connections and chat prefs. Everything
// here touches only the shared per-widget state, the build-job mirror and the record.

import { getWidgetRecord, newId, type WidgetChatMessage } from '~/widgets/db'
import { useWidgetGeneration } from '~/composables/codegen/useWidgetGeneration'
import {
  useWidgetBuildFailures,
  useWidgetBuildState,
  type WidgetBuildFailure
} from '~/composables/widgets/useWidgetBuildJobs'

/** The synthetic in-memory bubble shown while a DETACHED build (background job) is
 *  running for the widget. Pending, so persist() never stores it. */
export const BACKGROUND_BUILD_MSG_ID = 'background-build'

/**
 * How long a `pending` assistant bubble may claim ownership of the thread before a
 * reconcile stops honouring it. Only consulted when `generating` is already false —
 * i.e. no turn is actually running — so this is purely about not latching forever on a
 * placeholder whose turn died (a throw in an unforeseen place, or a composable torn
 * down mid-flight). Generous enough never to race a live build handing off between the
 * stream ending and the version being committed.
 */
export const PENDING_OWNERSHIP_TTL_MS = 5 * 60_000

/** A pending bubble with no live turn behind it. Bubbles predating the stamp are
 *  treated as expired — they can only come from a session that is already over. */
export function pendingExpired(m: WidgetChatMessage, now = Date.now()): boolean {
  return now - (m.pendingSince ?? 0) > PENDING_OWNERSHIP_TTL_MS
}

/**
 * Decorate a persisted thread for display: settle flags, then synthesize the tail. A
 * thread ending on a user turn either has a DETACHED build still running (→ a pending
 * "building in the background" bubble) or was cut off before the turn settled (→ a
 * retryable "interrupted" card — never a silently unanswered question).
 */
export function decorateThread(
  stored: WidgetChatMessage[],
  opts: { building: boolean; failure?: WidgetBuildFailure }
): WidgetChatMessage[] {
  const thread = stored.map((m) => ({ ...m, pending: false }))
  const last = thread[thread.length - 1]
  if (last?.role !== 'user') return thread
  if (opts.building) {
    thread.push({ id: BACKGROUND_BUILD_MSG_ID, role: 'assistant', content: '', pending: true })
  } else {
    // Only a failure that POST-DATES this turn can be its explanation. Without the
    // check, an unanswered question from last week would inherit the reason from
    // whatever the account built (and failed) most recently.
    const failure = opts.failure && opts.failure.at >= (last.at ?? 0) ? opts.failure : undefined
    thread.push({
      id: newId(),
      role: 'assistant',
      content: '',
      pending: false,
      error: true,
      retryable: true,
      interrupted: true,
      ...(failure?.aiUnavailable ? { aiUnavailable: true } : failure?.reason ? { reason: failure.reason } : {})
    })
  }
  return thread
}

/** Identity of the SETTLED conversation, ignoring transients (pending bubbles,
 *  synthesized interrupted cards) — the signal for "did someone else settle a turn we
 *  haven't seen?". */
export function settledIds(msgs: WidgetChatMessage[]): string {
  return msgs
    .filter((m) => !m.pending && !m.interrupted)
    .map((m) => m.id)
    .join('|')
}

/** Which tail state a decorated thread ends in — the thing that flips when a build
 *  starts or settles without the settled turns themselves changing.
 *
 *  The reason is part of the identity, not decoration: the failure row is read by a
 *  query that lands AFTER the card is first synthesized, so a tail keyed on
 *  'interrupted' alone would latch the vague card and never adopt the explanation
 *  that arrived a moment later. */
function tailKind(msgs: WidgetChatMessage[]): string {
  const last = msgs[msgs.length - 1]
  if (last?.id === BACKGROUND_BUILD_MSG_ID) return 'building'
  if (last?.interrupted) return `interrupted:${last.aiUnavailable ? 'ai' : ''}:${last.reason ?? ''}`
  return 'settled'
}

/**
 * Reconcile ONE widget's in-memory thread against the stored record. Idempotent and
 * cheap — callers ping it freely (mount, job transitions, remote doc arrival).
 *
 * Skipped while a LOCAL turn is live: it owns the thread and persists on settle. That
 * ownership now EXPIRES (see pendingExpired), because an abandoned placeholder used to
 * lock a widget's thread out of every reconcile for the rest of the session.
 *
 * Returns whether the in-memory thread changed, so callers can react (e.g. flip a
 * widget's view mode to show a conversation that just arrived).
 */
export async function hydrateWidgetThread(widgetId: string): Promise<boolean> {
  const { chatMessages, generating } = useWidgetGeneration(widgetId)
  const builds = useWidgetBuildState()
  if (generating.value) return false

  const rec = await getWidgetRecord(widgetId)
  const stored = rec?.chat ?? []
  const building = !!builds.value[widgetId]
  const failure = useWidgetBuildFailures().value[widgetId]
  const decorate = (msgs: WidgetChatMessage[]) => decorateThread(msgs, { building, failure })
  const current = chatMessages.value

  if (!current.length) {
    if (!stored.length) return false
    chatMessages.value = decorate(stored)
    return true
  }

  // A real local pending turn (not our synthetic background bubble) owns the thread.
  if (current.some((m) => m.pending && m.id !== BACKGROUND_BUILD_MSG_ID && !pendingExpired(m))) {
    return false
  }

  // Another device (or a background build) settled a turn we haven't seen.
  if (stored.length && settledIds(stored) !== settledIds(current)) {
    chatMessages.value = decorate(stored)
    return true
  }

  // Same settled turns — but the TAIL may need to flip (job appeared → pending bubble;
  // job settled with no result → interrupted card; and vice versa).
  const base = stored.length ? stored : current.filter((m) => !m.pending && !m.interrupted)
  const decorated = decorate(base)
  if (settledIds(decorated) === settledIds(current) && tailKind(decorated) !== tailKind(current)) {
    chatMessages.value = decorated
    return true
  }
  return false
}

/**
 * Does this widget have anything to show in its chat view — a thread in memory, or a
 * build running (here or on another device)? Synchronous on purpose: callers must be
 * able to ask this on a hot path (e.g. a document pointerdown handler) without an async
 * read, and hydrateWidgetThread is what makes the in-memory answer authoritative.
 */
export function widgetHasThread(widgetId: string): boolean {
  if (useWidgetGeneration(widgetId).chatMessages.value.length) return true
  return !!useWidgetBuildState().value[widgetId]
}
