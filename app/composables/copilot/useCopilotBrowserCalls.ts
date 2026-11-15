// The tab's half of a Copilot server run's browser calls (server/utils/copilotBrowserCalls.ts).
//
// A platform-mode turn runs on the server; its app tools need this window. The server
// asks with a `browserCall` patch on the tool step — delivered on the attached stream
// AND through the run mirror — and THIS module carries it out:
//
//   - only in the tab that sent the turn (`originTab` === this tab's originId), once
//     (stream + mirror dedupe), and only while the server still waits (`deadline`);
//   - after the layout write it depends on has reached this tab (`afterRev`);
//   - through the SAME executor the browser loop uses (makeCopilotExecutor + the app
//     deps), so a tool behaves identically wherever the turn runs;
//   - consequential calls are two-phase: after the user's yes the call is CLAIMED, and
//     acted on only if the server is still waiting — a yes after a Stop or a timeout
//     sends nothing;
//   - every call can be withdrawn (Stop, the server clearing it, account switch, app
//     lock): its confirm dialog disappears and nothing happens.

import type { CopilotBrowserCall, CopilotEvent } from '~/copilot/copilotTypes'
import type { MirroredCopilotRun } from '~/composables/copilot/useCopilotRuns'
import type { useCopilotToolDeps } from '~/composables/copilot/useCopilotToolDeps'
import type { AppConfirmRequest } from '~/copilot/copilotAppTools'
import { makeCopilotExecutor, type CopilotToolDeps } from '~/copilot/copilotTools'
import { needsConfirm } from '~/copilot/appActions'
import { answerBrowserCall, claimBrowserCall } from '~/copilot/copilotRunClient'
import { originId } from '~/sync/outbox'
import { currentLayoutRev } from '~/sync/layoutSync'

/** How long a view call waits for the layout revision it depends on. */
const AFTER_REV_WAIT_MS = 5_000

/** Calls already taken by this tab (`runId:callId`). Plain module state: the stream and
 *  the mirror both deliver the same call, and both must lead to ONE execution. */
const handled = new Set<string>()
/** In-flight calls by `runId:toolUseId` — what a cleared patch / Stop withdraws. */
const active = new Map<string, { callKey: string, controller: AbortController }>()

/** Withdraw every call this tab is carrying out (account switch, app lock, sign-out). */
export function abortAllBrowserCalls(): void {
  for (const { controller } of active.values()) controller.abort()
  active.clear()
}

/** Withdraw the calls of one run (Stop). */
export function abortRunBrowserCalls(runId: string): void {
  for (const [key, entry] of active) {
    if (!key.startsWith(`${runId}:`)) continue
    entry.controller.abort()
    active.delete(key)
  }
}

/** Test hook. */
export function __resetBrowserCalls(): void {
  handled.clear()
  abortAllBrowserCalls()
}

async function waitForRev(rev: number | undefined, signal: AbortSignal): Promise<void> {
  if (rev == null) return
  const until = Date.now() + AFTER_REV_WAIT_MS
  while (currentLayoutRev() < rev && Date.now() < until && !signal.aborted) {
    await new Promise((r) => setTimeout(r, 100))
  }
}

export function useCopilotBrowserCalls(toolDeps: ReturnType<typeof useCopilotToolDeps>) {
  /** Carry out one call. Never throws; always answers (unless withdrawn). */
  async function run(call: CopilotBrowserCall, toolUseId: string): Promise<void> {
    const callKey = `${call.runId}:${call.callId}`
    const slot = `${call.runId}:${toolUseId}`
    const controller = new AbortController()
    active.get(slot)?.controller.abort()
    active.set(slot, { callKey, controller })
    const { signal } = controller
    let result: { content: string, isError?: boolean, images?: Array<{ mediaType: string, data: string }> }
    try {
      await waitForRev(call.afterRev, signal)
      if (signal.aborted) return
      const base: CopilotToolDeps = toolDeps.buildDeps({ app: true, signal })
      /** Phase two only after the user's yes AND a successful claim. */
      const claimed = async (yes: boolean) => {
        if (!yes || signal.aborted || Date.now() > call.deadline) return false
        const accepted = await claimBrowserCall(call.runId, call.callId, fetch, signal)
        // A Stop may arrive while the claim is on the wire. That response is
        // permission to proceed only while this local operation is still live.
        return accepted && !signal.aborted && Date.now() <= call.deadline
      }

      if (call.name === '__confirm') {
        if (!base.app) throw new Error('App control is not available here.')
        const yes = await base.app.confirm(call.input as unknown as AppConfirmRequest)
        if (signal.aborted) return
        result = { content: (await claimed(yes === true)) ? 'approved' : 'declined' }
      } else {
        const consequential = needsConfirm(call.name, call.input)
        const deps: CopilotToolDeps = consequential && base.app
          ? { ...base, app: { ...base.app, confirm: async (req) => { const answer = await base.app!.confirm(req); return typeof answer === 'boolean' ? claimed(answer) : answer } } }
          : base
        const execute = makeCopilotExecutor(deps)
        const out = await execute(call.name, call.input, call.callId)
        if (signal.aborted) return
        result = {
          content: out.content,
          ...(out.isError ? { isError: true } : {}),
          ...(out.images?.length ? { images: out.images } : {})
        }
      }
    } catch (err) {
      if (signal.aborted) return
      result = { content: `Error: ${err instanceof Error ? err.message : String(err)}`, isError: true }
    } finally {
      if (active.get(slot)?.callKey === callKey) active.delete(slot)
    }
    if (!signal.aborted) await answerBrowserCall(call.runId, call.callId, result)
  }

  /** A browser call arrived (stream frame or mirror). */
  function handle(call: CopilotBrowserCall | null | undefined, toolUseId: string): void {
    if (!call || call.originTab !== originId()) return
    if (Date.now() > call.deadline) return
    const callKey = `${call.runId}:${call.callId}`
    if (handled.has(callKey)) return
    handled.add(callKey)
    // Bounded: a call id is only ever re-delivered while its run is live.
    if (handled.size > 500) handled.delete(handled.values().next().value as string)
    void run(call, toolUseId)
  }

  /** The server stopped waiting on a step's call: withdraw it here too. */
  function cleared(runId: string, toolUseId: string): void {
    const slot = `${runId}:${toolUseId}`
    const entry = active.get(slot)
    if (!entry) return
    entry.controller.abort()
    active.delete(slot)
  }

  /** Pick up calls from a mirrored run (a dropped stream, or the mirror beat it). */
  function scanRun(run: MirroredCopilotRun): void {
    const events = run.progress?.events ?? []
    const live = new Set<string>()
    const visit = (evs: CopilotEvent[]) => {
      for (const e of evs) {
        if (e.type !== 'tool') continue
        if (e.browserCall && e.status === 'running') {
          live.add(`${run.id}:${e.useId}`)
          handle(e.browserCall, e.useId)
        }
      }
    }
    visit(events)
    // A call this tab is running that the run no longer shows was withdrawn.
    for (const slot of [...active.keys()]) {
      if (slot.startsWith(`${run.id}:`) && !live.has(slot) && run.status !== 'running') {
        active.get(slot)?.controller.abort()
        active.delete(slot)
      }
    }
  }

  return { handle, cleared, scanRun }
}
