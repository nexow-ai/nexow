// Browser calls of a Copilot server run (see migration 0203).
//
// A platform-mode turn runs here, but the app tools (open a panel, switch the screen
// the user is LOOKING at, send a DM through their session, capture a widget) and a few
// data tools need the live app window. The broker asks the tab that sent the turn:
//
//   1. a row in copilot_run_calls (the answer slot + the resume ledger);
//   2. a `browserCall` progress patch on the tool step — it reaches the attached tab as
//      a frame and every device through the checkpoint mirror, but only the tab named
//      `originTab` acts on it;
//   3. ONE poller per run reads every open call in one query (fast for the first
//      seconds, then backing off), and also watches for a Stop on the run row.
//
// Never throws: a timeout, a Stop, a closed window or a missing table all come back as
// an error RESULT the model can say out loud. Consequential calls are two-phase — the
// tab claims the call (POST …/claim) after the user's yes and before acting, and the
// claim only succeeds while this broker is still waiting — so a "yes" that arrives
// after a timeout or a Stop never sends anything.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database, Json } from '~/types/database.types'
import type { ToolResult, ToolResultImage } from '~/copilot/copilotAgentLoop'
import type { CopilotToolProgress } from '~/copilot/copilotTypes'
import { browserCallTimeoutMs, callInputHash, isNonIdempotent } from '~/copilot/appActions'
import { sleep as defaultSleep } from '#shared/utils/time'

type Db = SupabaseClient<Database>

/** Poll cadence: brisk while a view action is likely to come back at once, then calm
 *  (a confirmation can take a person a minute). */
export const BROWSER_CALL_FAST_MS = 250
export const BROWSER_CALL_SLOW_MS = 1_000
export const BROWSER_CALL_FAST_WINDOW_MS = 5_000
/** With no stream attached, how long the mirror path gets before "the app isn't open". */
export const BROWSER_CALL_DETACHED_GRACE_MS = 8_000

/** What the answer route accepts, and what a call resolves to. */
export interface BrowserCallResult {
  content: string
  isError?: boolean
  images?: ToolResultImage[]
}

export const BROWSER_CALL_MAX_CONTENT = 64_000
export const BROWSER_CALL_MAX_IMAGES = 4
/** Base64 characters per image (~520 KB of JPEG). */
export const BROWSER_CALL_MAX_IMAGE_CHARS = 700_000

const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp'])

/** Validate an answer body into a result, or say what is wrong with it. */
export function parseBrowserCallResult(body: unknown): { ok: true, result: BrowserCallResult } | { ok: false, message: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, message: 'Missing body' }
  const b = body as Record<string, unknown>
  if (typeof b.content !== 'string') return { ok: false, message: 'Missing content' }
  const images: ToolResultImage[] = []
  if (b.images != null) {
    if (!Array.isArray(b.images) || b.images.length > BROWSER_CALL_MAX_IMAGES) return { ok: false, message: 'Too many images' }
    for (const raw of b.images) {
      const img = (raw ?? {}) as Record<string, unknown>
      if (typeof img.mediaType !== 'string' || !IMAGE_TYPES.has(img.mediaType)) return { ok: false, message: 'Bad image type' }
      if (typeof img.data !== 'string' || !img.data || img.data.length > BROWSER_CALL_MAX_IMAGE_CHARS || !/^[A-Za-z0-9+/=]+$/.test(img.data)) {
        return { ok: false, message: 'Bad image data' }
      }
      images.push({ mediaType: img.mediaType as ToolResultImage['mediaType'], data: img.data })
    }
  }
  return {
    ok: true,
    result: {
      content: b.content.slice(0, BROWSER_CALL_MAX_CONTENT),
      ...(b.isError === true ? { isError: true } : {}),
      ...(images.length ? { images } : {})
    }
  }
}

export function browserCallsTableMissing(error: { code?: string, message?: string } | null | undefined): boolean {
  if (!error) return false
  return error.code === 'PGRST205' || error.code === '42P01'
    || (/copilot_run_calls/.test(error.message ?? '') && /does not exist|schema cache/i.test(error.message ?? ''))
}

/** What the model hears when there is no window to ask. */
export const NO_APP_WINDOW = "This needs the Nexow app open — the window the user is talking to didn't answer (it may be closed or offline). Say so briefly and continue with what you can do."

export interface BrowserCallBroker {
  /** Ask the origin tab to carry out `name(input)` for the tool step `toolUseId`. */
  ask: (toolUseId: string, name: string, input: Record<string, unknown>, opts?: { afterRev?: number, timeoutMs?: number }) => Promise<ToolResult>
  /** Whether calls can be made at all (false after the table turned out missing). */
  available: () => boolean
  /** Resolve every open call (Stop, settle) and stop polling. */
  dispose: (reason?: string) => void
}

export interface BrowserCallBrokerOptions {
  runId: string
  userId: string
  originTab: string
  onProgress: (toolUseId: string, patch: CopilotToolProgress) => void
  /** The run's own abort (Stop, timeout, detach). */
  signal: AbortSignal
  /** Whether a stream is attached right now (the route's flag, not the closure). */
  isAttached: () => boolean
  /** Clock + timers, injectable for tests. */
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

interface OpenCall {
  callId: string
  toolUseId: string
  name: string
  askedAt: number
  deadline: number
  resolve: (r: ToolResult) => void
}

export function createBrowserCallBroker(db: Db, opts: BrowserCallBrokerOptions): BrowserCallBroker {
  const now = opts.now ?? (() => Date.now())
  const sleep = opts.sleep ?? defaultSleep
  const open = new Map<string, OpenCall>()
  let seq = 0
  let available = true
  let polling = false
  let disposed = false
  let detachedSince: number | null = null

  const finish = (call: OpenCall, result: ToolResult) => {
    if (!open.has(call.callId)) return
    open.delete(call.callId)
    opts.onProgress(call.toolUseId, { browserCall: null })
    call.resolve(result)
  }

  /** Close a call's row with OUR result (timeout/stop) unless the tab answered first —
   *  in which case the tab's answer wins, and is what the model gets. */
  const closeRow = async (call: OpenCall, result: ToolResult): Promise<ToolResult> => {
    try {
      const { data } = await db
        .from('copilot_run_calls')
        .update({ result: result as unknown as Json, answered_at: new Date(now()).toISOString() })
        .eq('run_id', opts.runId)
        .eq('call_id', call.callId)
        .is('answered_at', null)
        .select('call_id')
      if (data?.length) return result
      const { data: row } = await db
        .from('copilot_run_calls')
        .select('result')
        .eq('run_id', opts.runId)
        .eq('call_id', call.callId)
        .maybeSingle()
      return toToolResult(row?.result) ?? result
    } catch {
      return result
    }
  }

  const failAll = (content: string) => {
    for (const call of [...open.values()]) {
      void closeRow(call, { content, isError: true }).then((r) => finish(call, r))
    }
  }

  const poll = async () => {
    if (polling) return
    polling = true
    try {
      while (open.size && !disposed) {
        const oldest = Math.min(...[...open.values()].map((c) => c.askedAt))
        await sleep(now() - oldest < BROWSER_CALL_FAST_WINDOW_MS ? BROWSER_CALL_FAST_MS : BROWSER_CALL_SLOW_MS)
        if (!open.size || disposed) break
        if (opts.signal.aborted) {
          failAll('Stopped before the app carried this out.')
          break
        }
        const ids = [...open.keys()]
        const [calls, runRow] = await Promise.all([
          db.from('copilot_run_calls').select('call_id, result, answered_at').eq('run_id', opts.runId).in('call_id', ids),
          db.from('copilot_runs').select('cancelled_at').eq('id', opts.runId).maybeSingle()
        ])
        if (runRow.data?.cancelled_at) {
          failAll('The user stopped this turn.')
          break
        }
        for (const row of calls.data ?? []) {
          if (!row.answered_at) continue
          const call = open.get(row.call_id)
          if (!call) continue
          const result = toToolResult(row.result) ?? { content: 'The app answered with nothing.', isError: true }
          finish(call, result)
          // Pictures are read once; the ledger keeps the text only.
          if (result.images?.length) {
            void db.from('copilot_run_calls')
              .update({ result: { content: result.content, isError: result.isError ?? false } as unknown as Json })
              .eq('run_id', opts.runId)
              .eq('call_id', row.call_id)
              .then(() => {}, () => {})
          }
        }
        const t = now()
        if (opts.isAttached()) detachedSince = null
        else detachedSince ??= t
        const gone = detachedSince != null && t - detachedSince > BROWSER_CALL_DETACHED_GRACE_MS
        for (const call of [...open.values()]) {
          if (gone) {
            void closeRow(call, { content: NO_APP_WINDOW, isError: true }).then((r) => finish(call, r))
          } else if (t > call.deadline) {
            const content = call.name === '__confirm' || /confirm/i.test(call.name)
              ? 'Nobody answered the confirmation in time — nothing was done.'
              : `The app did not finish "${call.name}" in time.`
            void closeRow(call, { content, isError: true }).then((r) => finish(call, r))
          }
        }
      }
    } catch (err) {
      console.warn('[copilot-run] browser-call poll failed', opts.runId, err instanceof Error ? err.message : err)
      failAll('Lost track of the app while waiting for it.')
    } finally {
      polling = false
      if (open.size && !disposed && !opts.signal.aborted) void poll()
    }
  }

  async function ask(toolUseId: string, name: string, input: Record<string, unknown>, o: { afterRev?: number, timeoutMs?: number } = {}): Promise<ToolResult> {
    if (!available || disposed) return { content: NO_APP_WINDOW, isError: true }
    if (opts.signal.aborted) return { content: 'Stopped before the app carried this out.', isError: true }
    const inputHash = callInputHash(name, input)

    // A resumed round re-asks with new tool_use ids: something that already happened
    // in this run (a DM went out) is answered from the ledger, not done twice.
    if (isNonIdempotent(name, input)) {
      const { data: prior, error } = await db
        .from('copilot_run_calls')
        .select('result')
        .eq('run_id', opts.runId)
        .eq('name', name)
        .eq('input_hash', inputHash)
        .not('answered_at', 'is', null)
        .not('claimed_at', 'is', null)
        .limit(1)
      if (browserCallsTableMissing(error)) {
        available = false
        return { content: NO_APP_WINDOW, isError: true }
      }
      const done = toToolResult(prior?.[0]?.result)
      if (done && !done.isError) return { content: `${done.content} (This was already done earlier in this turn, before a reconnect — not repeated.)` }
    }

    const callId = `${toolUseId}:${++seq}`
    const { error } = await db.from('copilot_run_calls').insert({
      run_id: opts.runId,
      call_id: callId,
      user_id: opts.userId,
      name,
      input_hash: inputHash
    })
    if (error) {
      if (browserCallsTableMissing(error)) available = false
      else console.warn('[copilot-run] could not record a browser call', opts.runId, error.message)
      return { content: NO_APP_WINDOW, isError: true }
    }

    const askedAt = now()
    const deadline = askedAt + (o.timeoutMs ?? browserCallTimeoutMs(name, input))
    return new Promise<ToolResult>((resolve) => {
      open.set(callId, { callId, toolUseId, name, askedAt, deadline, resolve })
      opts.onProgress(toolUseId, {
        browserCall: {
          callId,
          runId: opts.runId,
          name,
          input,
          originTab: opts.originTab,
          ...(o.afterRev != null ? { afterRev: o.afterRev } : {}),
          deadline
        }
      })
      void poll()
    })
  }

  return {
    ask,
    available: () => available && !disposed,
    dispose: (reason = 'The turn ended before the app carried this out.') => {
      if (disposed) return
      failAll(reason)
      disposed = true
    }
  }
}

function toToolResult(raw: unknown): ToolResult | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (typeof r.content !== 'string') return null
  const images = Array.isArray(r.images) ? (r.images as ToolResultImage[]) : undefined
  return { content: r.content, ...(r.isError === true ? { isError: true } : {}), ...(images?.length ? { images } : {}) }
}

/** Sweep calls older than a day (the copilot:run sweep's housekeeping). */
export async function sweepBrowserCalls(db: Db, olderThanMs = 24 * 60 * 60_000): Promise<void> {
  const { error } = await db
    .from('copilot_run_calls')
    .delete()
    .lt('asked_at', new Date(Date.now() - olderThanMs).toISOString())
  if (error && !browserCallsTableMissing(error)) console.warn('[copilot-run] browser-call sweep failed', error.message)
}
