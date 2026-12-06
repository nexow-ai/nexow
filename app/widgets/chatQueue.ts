// The widget chat's queue: prompts typed while a turn runs, drained one turn at a time (or
// all at once as a parallel team turn) as soon as the builder is free. Part of useWidgetChat.

import type { QueuedPrompt, composerState } from '~/widgets/chatComposerState'
import type { useWidgetChatAttachments } from '~/composables/widgets/useWidgetChatAttachments'
import type { useWidgetChatPrefs } from '~/composables/widgets/useWidgetChatPrefs'
import type { useWidgetBuildState } from '~/composables/widgets/useWidgetBuildJobs'
import type { useWidgetGeneration } from '~/composables/codegen/useWidgetGeneration'
import type { createChatCompaction } from './chatCompaction'
import type { SendOptions } from './chatTurn'
import { uid } from './chatHelpers'

export interface ChatQueueContext {
  widgetId: () => string
  chatMessages: ReturnType<typeof useWidgetGeneration>['chatMessages']
  generating: ReturnType<typeof useWidgetGeneration>['generating']
  prefs: ReturnType<typeof useWidgetChatPrefs>['prefs']
  builds: ReturnType<typeof useWidgetBuildState>
  nuxtApp: ReturnType<typeof tryUseNuxtApp>
  attachments: ReturnType<typeof useWidgetChatAttachments>
  queue: ReturnType<typeof composerState>['queue']
  inFlight: ReturnType<typeof composerState>['inFlight']
  editingId: ReturnType<typeof composerState>['editingId']
  hold: ReturnType<typeof composerState>['hold']
  resumedPast: ReturnType<typeof composerState>['resumedPast']
  send: (text: string, opts?: SendOptions) => Promise<{ builtVersion: boolean } | null>
  ensureQueueKeeper: (id: string, app: { runWithContext: (fn: () => unknown) => unknown } | null | undefined) => void
  compacting: ReturnType<typeof createChatCompaction>['compacting']
}

export function createChatQueue(x: ChatQueueContext) {
  const { widgetId, chatMessages, generating, prefs, builds, nuxtApp, attachments, queue, inFlight, editingId, hold, resumedPast, send, ensureQueueKeeper, compacting } = x

  function enqueue(item: Omit<QueuedPrompt, 'id' | 'at'>): QueuedPrompt {
    const q: QueuedPrompt = { id: uid(), at: Date.now(), ...item }
    queue.value = [...queue.value, q]
    ensureQueueKeeper(widgetId(), nuxtApp)
    return q
  }
  function dequeue(id: string): void {
    queue.value = queue.value.filter((q) => q.id !== id)
    if (editingId.value === id) editingId.value = null
    if (!queue.value.length) hold.value = null
  }
  /** Edit a queued prompt in place. While it is open the drain waits for it (in Parallel
   *  mode, for the whole queue, which goes out together). */
  function beginEditQueued(id: string): void {
    if (queue.value.some((q) => q.id === id)) editingId.value = id
  }
  /** Save an edit (`text`) or cancel it (no text). Emptied = removed from the queue. */
  function endEditQueued(id: string, text?: string): void {
    if (editingId.value === id) editingId.value = null
    if (text === undefined) return
    const next = text.trim()
    if (!next) {
      dequeue(id)
      return
    }
    queue.value = queue.value.map((q) => (q.id === id ? { ...q, text: next } : q))
  }
  /** Empty the queue and hand its items back (Stop returns them to the composer). */
  function takeQueue(): QueuedPrompt[] {
    const items = queue.value
    queue.value = []
    editingId.value = null
    hold.value = null
    return items
  }
  /** Carry on after a pause (see QueueHold): past the failed reply, if that was the cause. */
  function resumeQueue(): void {
    if (hold.value?.reason === 'failed') resumedPast.value = lastFailedReplyId()
    hold.value = null
    drainQueue()
  }

  /** The last reply, when it is a settled failure (an error card): the queue does not run
   *  past it on its own. */
  function lastFailedReplyId(): string | null {
    for (let i = chatMessages.value.length - 1; i >= 0; i--) {
      const m = chatMessages.value[i]!
      if (m.role !== 'assistant') continue
      return m.error && !m.pending ? m.id : null
    }
    return null
  }

  /**
   * Send what is queued, once the builder is free.
   *
   * THE QUEUE USED TO STALL FOR GOOD. This only ran from send()'s finally, and only if the
   * builder was free at that very moment — so a turn that handed over to a background build
   * (any long build does) or settled while the AI layer still read `generating` left its
   * queue stranded: nothing ever looked at it again. It is now also driven by a watcher on
   * everything that holds the builder (see the end of this composable), so whichever of
   * those clears last sends the next prompt.
   *
   * 'sequential' sends the next prompt as its own turn; 'parallel' sends the WHOLE queue as
   * one turn that a team of agents works at the same time (queuedBatchAddendum). Either way
   * the builder is RESERVED here, synchronously, so a second drain in the same tick (another
   * instance's watcher) finds it busy instead of taking a prompt that would then be refused.
   */
  function drainQueue(): void {
    // A pause for a failed reply ends by itself once a later turn (one the user sent by
    // hand, or a Retry) has succeeded: the reason to wait is gone.
    if (hold.value?.reason === 'failed' && !lastFailedReplyId()) hold.value = null
    if (!queue.value.length || hold.value) return
    if (generating.value || inFlight.value || builds.value[widgetId()] || compacting.value) return
    // The turn before the queue failed: the prompts behind it usually build on it, so they
    // wait for the user (Resume) instead of failing one after another.
    const failed = lastFailedReplyId()
    if (failed && failed !== resumedPast.value) {
      hold.value = { reason: 'failed', at: Date.now() }
      return
    }
    const parallel = prefs.value.queueMode === 'parallel' && queue.value.length > 1
    let batch: QueuedPrompt[]
    if (parallel) {
      if (editingId.value) return
      batch = queue.value.slice()
    } else {
      const next = queue.value[0]!
      if (next.id === editingId.value) return
      batch = [next]
    }
    const taken = new Set(batch.map((q) => q.id))
    queue.value = queue.value.filter((q) => !taken.has(q.id))
    inFlight.value = true
    // On a microtask, so a settling turn's own finally has fully unwound first.
    queueMicrotask(() => {
      inFlight.value = false
      void sendQueued(batch)
    })
  }

  async function sendQueued(batch: QueuedPrompt[]): Promise<void> {
    const one = batch.length === 1 ? batch[0]! : null
    const files = batch.flatMap((q) => q.attachments ?? [])
    const stagedBefore = attachments.staged.value.slice()
    if (files.length) attachments.restage(files)
    const mentioned = [...new Set(batch.flatMap((q) => q.mentionedFiles ?? []))]
    let started = false
    try {
      await send(one ? one.text : batch.map((q, i) => `${i + 1}. ${q.text}`).join('\n\n'), {
        plan: batch.every((q) => q.plan),
        mentionedFiles: mentioned.length ? mentioned : undefined,
        // A parallel queue IS a team turn: that is what Parallel means.
        ...(one ? {} : { batch: batch.length, team: 'turbo' as const }),
        onStarted: () => { started = true }
      })
    } finally {
      if (!started) {
        // Refused before it reached the thread (a compiled copy, someone else building a
        // shared screen, Stop during a fold): nothing is lost. The prompts go back to the
        // front of the queue, the composer gets its own files back, and the queue waits.
        if (files.length) attachments.restage(stagedBefore)
        queue.value = [...batch, ...queue.value]
        // Refused only because something else took the builder first (another device's
        // build, a fold): no pause — the watcher sends it as soon as that is over.
        const taken = generating.value || inFlight.value || !!builds.value[widgetId()] || compacting.value
        if (!taken) hold.value = { reason: 'refused', at: Date.now() }
      }
    }
  }

  return { enqueue, dequeue, beginEditQueued, endEditQueued, takeQueue, resumeQueue, drainQueue }
}
