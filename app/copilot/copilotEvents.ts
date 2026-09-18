// The one reducer that turns the agent loop's LoopEvents into the timeline of
// CopilotEvents an assistant turn carries — shared by the browser (where the target
// array is Vue-reactive and paints live) and the server run engine (where it builds
// the checkpointed progress and the settled turn). One implementation, so a turn
// recorded on the server is indistinguishable from one recorded in the tab.
//
// Mutation is IN PLACE on purpose: the browser hands in the live reactive `events`
// array of the streaming message, and per-token delta painting stays a string append
// on one reactive object rather than a whole-array reassignment.

import type { LoopEvent } from './copilotAgentLoop'
import { copilotToolKind, copilotToolTitle } from './copilotTools'
import { copilotUid, type CopilotEvent, type CopilotToolProgress } from './copilotTypes'

export interface CopilotEventRecorder {
  onEvent: (ev: LoopEvent) => void
  /** Live patch from a running tool (see makeCopilotExecutor hooks). */
  onProgress: (toolUseId: string, patch: CopilotToolProgress) => void
}

/**
 * Build a recorder over `getEvents()` — the array to append to / mutate. It is a
 * getter (not the array itself) so the browser can resolve the live message's array
 * on every event; a caller with a plain array just returns it.
 *
 * `seed` pre-registers tool/search steps that already exist in the array (a resumed
 * server run picks up a checkpoint) so a late `tool-result` for one of them finds
 * its step instead of minting a duplicate.
 */
export function createCopilotEventRecorder(getEvents: () => CopilotEvent[] | undefined): CopilotEventRecorder {
  const byKey = new Map<string, string>() // blockKey/toolUseId → event id
  // Progress patches can arrive before the tool-run event has created the step
  // (the executor is called synchronously after tool-run, but a fake/test client
  // or a future reorder must not lose the binding) — so they're replayed on create.
  const pendingProgress = new Map<string, CopilotToolProgress>()

  for (const e of getEvents() ?? []) {
    if (e.type === 'tool' || e.type === 'search') byKey.set(e.useId, e.id)
  }

  function applyProgress(e: CopilotEvent | undefined, patch: CopilotToolProgress) {
    if (e?.type !== 'tool') return
    if (patch.build) e.build = patch.build
    if (patch.ask) e.ask = patch.ask
  }

  function push(ev: CopilotEvent) {
    getEvents()?.push(ev)
  }
  function find(eventId: string): CopilotEvent | undefined {
    return getEvents()?.find((e) => e.id === eventId)
  }
  function ensureStep(mapKey: string, make: () => CopilotEvent): CopilotEvent | undefined {
    let e = find(byKey.get(mapKey) ?? '')
    if (!e) {
      e = make()
      byKey.set(mapKey, e.id)
      push(e)
      const queued = pendingProgress.get(mapKey)
      if (queued) {
        pendingProgress.delete(mapKey)
        applyProgress(find(e.id), queued)
      }
    }
    return e
  }

  function onProgress(toolUseId: string, patch: CopilotToolProgress) {
    const e = find(byKey.get(toolUseId) ?? '')
    if (e) applyProgress(e, patch)
    else pendingProgress.set(toolUseId, patch)
  }

  function onEvent(ev: LoopEvent) {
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
        const e = ensureStep(ev.toolUseId, () => ({ id: copilotUid(), type: 'tool', useId: ev.toolUseId, name: ev.name, kind: copilotToolKind(ev.name), title: copilotToolTitle(ev.name), status: 'running', startedAt: Date.now() }))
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

  return { onEvent, onProgress }
}

/**
 * Close every step still 'running' in a timeline that is being settled — a turn that
 * ended (error, cancel, interruption) must not leave a spinner behind. Steps become
 * 'error'; open thinking/text blocks are marked done. Returns a NEW array.
 */
export function settleOpenSteps(events: CopilotEvent[]): CopilotEvent[] {
  return events.map((e) => {
    if ((e.type === 'tool' || e.type === 'search') && e.status === 'running') return { ...e, status: 'error' as const }
    if ((e.type === 'thinking' || e.type === 'text') && e.done === false) return { ...e, done: true }
    return e
  })
}

/**
 * The timeline a RESUMED run starts from: everything a checkpoint recorded up to the
 * last completed round. Steps still running at the checkpoint belonged to the round
 * that was cut off, and the resume regenerates that round — so they are dropped
 * rather than shown twice (once dead, once live). Open text/thinking blocks of that
 * round go the same way.
 */
export function eventsForResume(events: CopilotEvent[]): CopilotEvent[] {
  return events.filter((e) => {
    if ((e.type === 'tool' || e.type === 'search') && e.status === 'running') return false
    if ((e.type === 'thinking' || e.type === 'text') && e.done === false) return false
    return true
  })
}
