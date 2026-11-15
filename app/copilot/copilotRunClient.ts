// Browser transport for a durable Copilot run (platform mode).
//
// POSTs the turn to /api/copilot/run and consumes the NDJSON of CopilotRunFrames the
// route streams while this tab stays attached: loop events (painted by the same
// recorder the browser loop used), tool progress, per-round usage, and a terminal
// `__done` / `__error` frame. A stream that ends WITHOUT a terminal frame is not a
// failure here — unlike the per-round proxy it replaced — because the turn is not
// ours to lose: the server checkpointed it and will finish it. That outcome is
// reported as 'detached' so the panel switches to mirroring the run row.
//
// DOM-free apart from fetch/ReadableStream, so it stays unit-testable with a fake
// fetch. 402 → InsufficientCreditsError, 401 → AuthRequiredError (the codegen
// transport contracts).

import {
  AuthRequiredError,
  InsufficientCreditsError,
  aiTransportError
} from '~/codegen/credits'
import { stallGuarded } from '~/codegen/streamWatchdog'
import { parseCopilotRunFrame, type CopilotRunFrame, type CopilotRunPayload } from './copilotRun'

const ENDPOINT = '/api/copilot/run'

export interface CopilotRunRequest extends CopilotRunPayload {
  conversationId: string
  turnId: string
  /** This tab can carry out browser calls (the app tool group). */
  browserTools?: boolean
}

export type CopilotRunEnd =
  | { kind: 'done', usage: CopilotRunFrame & { type: '__done' } }
  | { kind: 'error', frame: CopilotRunFrame & { type: '__error' } }
  /** The connection ended before the turn did; the run continues server-side. */
  | { kind: 'detached' }
  /** The server says this turn already ran (a retried POST): adopt the doc. */
  | { kind: 'already-ran' }

export interface CopilotRunHandlers {
  /** The row id, as soon as the route has it. */
  onRun?: (runId: string) => void
  onFrame: (frame: CopilotRunFrame) => void
}

/**
 * Start (or re-attach to) the run for one turn and consume its frames until the
 * stream ends. Resolves with how it ended; throws only for a pre-stream refusal
 * (auth, credits, transport) — once the stream is open, every outcome is a value.
 */
export async function startCopilotRun(
  body: CopilotRunRequest,
  handlers: CopilotRunHandlers,
  options: { signal?: AbortSignal, fetchImpl?: typeof fetch } = {}
): Promise<CopilotRunEnd> {
  const doFetch = options.fetchImpl ?? fetch
  const res = await doFetch(ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: options.signal
  })
  if (res.status === 402) {
    const payload = await res.json().catch(() => ({}) as Record<string, unknown>)
    const data = payload as { data?: { balance?: number }, balance?: number }
    throw new InsufficientCreditsError(Number(data?.data?.balance ?? data?.balance ?? 0))
  }
  if (res.status === 401) throw new AuthRequiredError()
  if (res.status === 409) return { kind: 'already-ran' }
  if (!res.ok || !res.body) throw await aiTransportError(res, 'Copilot request failed')

  const reader = stallGuarded(res.body.getReader())
  const decoder = new TextDecoder()
  let buf = ''
  let end: CopilotRunEnd | null = null

  const handle = (raw: string) => {
    const frame = parseCopilotRunFrame(raw)
    if (!frame) return
    if (frame.type === 'run') {
      handlers.onRun?.(frame.id)
      return
    }
    if (frame.type === 'ping') return
    if (frame.type === '__done') {
      end = { kind: 'done', usage: frame }
      return
    }
    if (frame.type === '__error') {
      end = { kind: 'error', frame }
      return
    }
    handlers.onFrame(frame)
  }

  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buf += decoder.decode(value, { stream: true })
    let nl: number
    while ((nl = buf.indexOf('\n')) >= 0) {
      handle(buf.slice(0, nl))
      buf = buf.slice(nl + 1)
    }
  }
  buf += decoder.decode()
  handle(buf)

  return end ?? { kind: 'detached' }
}

/** Ask the server to stop a run (any device). Body is `{}` on purpose: the guarded
 *  route family requires a Content-Length. */
export async function cancelCopilotRun(runId: string, fetchImpl: typeof fetch = fetch, strict = false): Promise<void> {
  const response = await fetchImpl(`/api/copilot/runs/${encodeURIComponent(runId)}/cancel`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}'
  }).catch((err) => { if (strict) throw err; return null })
  if (strict && response && !response.ok) throw new Error('Cancellation was not acknowledged. Refresh status and try Stop again.')
}

/** Answer a trade confirmation a run parked on its row. */
export async function confirmCopilotRun(runId: string, toolUseId: string, approved: boolean, fetchImpl: typeof fetch = fetch): Promise<void> {
  await fetchImpl(`/api/copilot/runs/${encodeURIComponent(runId)}/confirm`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ toolUseId, approved })
  }).catch(() => {})
}

/** Stop ONE agent of a crew in a run (any device). True when the server took it. */
export async function stopCopilotRunLane(runId: string, laneId: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  try {
    const res = await fetchImpl(`/api/copilot/runs/${encodeURIComponent(runId)}/lanes/${encodeURIComponent(laneId)}/stop`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}'
    })
    return res.ok
  } catch {
    return false
  }
}

/** Phase one of a consequential browser call: true only when the server is still
 *  waiting on it and nobody claimed it yet — the tab acts ONLY then. */
export async function claimBrowserCall(runId: string, callId: string, fetchImpl: typeof fetch = fetch, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return false
  try {
    const res = await fetchImpl(`/api/copilot/runs/${encodeURIComponent(runId)}/calls/${encodeURIComponent(callId)}/claim`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
      signal
    })
    if (!res.ok) return false
    const out = (await res.json().catch(() => null)) as { ok?: boolean } | null
    return !signal?.aborted && out?.ok === true
  } catch {
    return false
  }
}

/** The tab's answer to a browser call (first answer wins server-side). */
export async function answerBrowserCall(
  runId: string,
  callId: string,
  result: { content: string, isError?: boolean, images?: Array<{ mediaType: string, data: string }> },
  fetchImpl: typeof fetch = fetch
): Promise<boolean> {
  try {
    const res = await fetchImpl(`/api/copilot/runs/${encodeURIComponent(runId)}/calls/${encodeURIComponent(callId)}/answer`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(result)
    })
    return res.ok
  } catch {
    return false
  }
}
