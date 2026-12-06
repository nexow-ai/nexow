// The server-side build loop asking the user's TAB to run something.
//
// run_js executes in the widget's REPL frame — the browser is where ctx.data, the
// connected venues and the user's keys are. The loop runs in a Worker, and a second
// request (the tab's answer) can land on another isolate, so the two halves meet in
// the database: the loop parks the call on the job row, the tab answers through
// /api/widgets/jobs/:id/tool-result, the loop polls. Same shape as the Copilot's
// pending_confirm (server/utils/copilotRunner.ts#waitForConfirm). A timeout is an
// error RESULT the model reads, never a retry and never a thrown turn.

import {
  BROWSER_TOOL_POLL_MS,
  BROWSER_TOOL_TIMEOUT_MS,
  BROWSER_TOOL_TIMEOUT_RESULT,
  isPendingBrowserTool,
  type PendingBrowserTool
} from '~/codegen/replTool'
import { sleep as defaultSleep } from '#shared/utils/time'

/** The slice of a Supabase client this needs — structural, so tests pass a fake. */
export interface BrowserToolDb {
  from: (table: 'widget_build_jobs') => {
    update: (values: { pending_tool: unknown }) => { eq: (col: 'id', v: string) => PromiseLike<{ error?: unknown }> }
    select: (cols: string) => {
      eq: (col: 'id', v: string) => { maybeSingle: () => PromiseLike<{ data?: { pending_tool?: unknown; cancelled_at?: string | null } | null }> }
    }
  }
}

/**
 * Run tasks one after another. The job row has ONE `pending_tool` slot, so two run_js
 * calls in a round (parallel siblings, two subagents) must park in turn — overlapping,
 * the second overwrites the first and the first waits out its timeout. A failed task
 * does not stop the queue.
 */
export function createSerialQueue(): <T>(task: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve()
  return <T>(task: () => Promise<T>): Promise<T> => {
    const run = tail.then(task)
    tail = run.then(() => {}, () => {})
    return run
  }
}

export const BROWSER_TOOL_CANCELLED_RESULT = 'error: the turn was stopped before the console answered.'

export interface WaitForBrowserToolOptions {
  signal?: AbortSignal
  pollMs?: number
  timeoutMs?: number
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

/** Park `ask` on the job row and wait for the tab's answer. Resolves to the tool-result text. */
export async function waitForBrowserTool(db: BrowserToolDb, jobId: string, ask: PendingBrowserTool, opts: WaitForBrowserToolOptions = {}): Promise<string> {
  const now = opts.now ?? (() => Date.now())
  const sleep = opts.sleep ?? defaultSleep
  const pollMs = opts.pollMs ?? BROWSER_TOOL_POLL_MS
  const deadline = now() + (opts.timeoutMs ?? BROWSER_TOOL_TIMEOUT_MS)
  try {
    await db.from('widget_build_jobs').update({ pending_tool: ask }).eq('id', jobId)
  } catch {
    return BROWSER_TOOL_TIMEOUT_RESULT
  }
  try {
    while (now() < deadline) {
      if (opts.signal?.aborted) return BROWSER_TOOL_CANCELLED_RESULT
      await sleep(pollMs)
      let row: { pending_tool?: unknown; cancelled_at?: string | null } | null | undefined
      try {
        row = (await db.from('widget_build_jobs').select('pending_tool, cancelled_at').eq('id', jobId).maybeSingle()).data
      } catch {
        continue
      }
      if (row?.cancelled_at) return BROWSER_TOOL_CANCELLED_RESULT
      const current = row?.pending_tool
      if (isPendingBrowserTool(current) && current.toolUseId === ask.toolUseId && typeof current.result === 'string') {
        return current.result
      }
    }
    return BROWSER_TOOL_TIMEOUT_RESULT
  } finally {
    try {
      await db.from('widget_build_jobs').update({ pending_tool: null }).eq('id', jobId)
    } catch {
      // Best effort: a stale ask is harmless, the row is reaped with the job.
    }
  }
}
