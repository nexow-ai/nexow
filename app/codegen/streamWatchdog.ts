// A stall deadline for platform AI streams.
//
// Both AI transports read a response body until `done`. Neither had ANY client-side
// deadline: the only one in the system is the route's own CODEGEN_TIMEOUT_MS, and that
// protects the server, not the browser. When a connection black-holes — which on a
// phone changing cell, losing wifi, or being backgrounded mid-build is ordinary, not
// exotic — the socket is never closed and never errors. `reader.read()` simply never
// settles again.
//
// Nothing downstream can recover from that. The read loop is awaited inside a `try`
// whose `finally` clears the one-turn-at-a-time lock (`generating` for the widget
// builder, `isStreaming` for the Copilot), so a promise that never settles means that
// lock is held FOREVER: the composer disables itself, the spinner runs forever, and
// send() silently no-ops for the rest of the session. That is the other half of "it
// just gets stuck with no error" — the half no in-band error frame can reach, because
// no bytes are arriving to carry one.
//
// So: bound the SILENCE, not the total duration. A build legitimately runs for minutes
// (extended thinking, doc reads, web search), but a healthy stream is never quiet for
// long — the routes interleave thinking/phase/tool records the whole way through, and
// a healthy route always terminates itself within CODEGEN_TIMEOUT_MS. The window below
// therefore sits ABOVE the server's own deadline: if the server is alive it always
// speaks first (with a proper error frame), and this only ever fires when the
// connection is genuinely dead.

import { AiStreamInterruptedError } from './credits'

/**
 * How long a platform AI stream may go without delivering a single byte.
 *
 * Deliberately longer than the routes' CODEGEN_TIMEOUT_MS (120s) plus their settle:
 * a reachable server always ends the turn itself, so anything past this window means
 * the connection is gone, not that the model is slow.
 */
export const AI_STREAM_STALL_MS = 150_000

/**
 * The same window for a WIDGET BUILD, whose route runs to WIDGET_BUILD_TIMEOUT_MS.
 *
 * The invariant above is what makes this a second constant rather than a bigger first
 * one: the guard has to outlast the server's own deadline, or it starts killing healthy
 * builds instead of dead connections — and the widget route's deadline is now 300s while
 * every other AI route still ends itself at 120s. Raising the shared window to cover
 * widgets would make a dead phone connection take five and a half minutes to surface on
 * the Copilot too, so the longer wait is scoped to the one route that earned it.
 */
export const AI_STREAM_BUILD_STALL_MS = 330_000

/**
 * How often a widget-build stream sends a keepalive `ping` record while it has nothing
 * else to say (a long tool call, a slow upstream prefill).
 *
 * A build SLICE now runs up to WIDGET_BUILD_TIMEOUT_MS (12 min) — longer than the stall
 * window above — so "the server always ends the turn before the window" no longer holds by
 * itself. The keepalive is what makes the window mean "dead connection" again: a live
 * route is never silent for longer than this, whatever its deadline.
 */
export const BUILD_STREAM_KEEPALIVE_MS = 20_000

/**
 * How long an AI request may take to ANSWER AT ALL — i.e. to deliver response headers.
 *
 * The stall guard below wraps the body READER, so it only starts protecting once there
 * is a body to read. `await fetch(...)` itself had no deadline, and a connection that
 * black-holes before the response line is the same dead socket described above: the
 * promise never settles, and the turn hangs holding the one-turn-at-a-time lock.
 *
 * Sized for the slowest healthy open, not for the model. Widget generate flushes a
 * phase ping (and thus headers) before its credit-gate / job-row writes, so this is
 * proxy/network latency to first byte — not ledger time. Nothing legitimate takes a
 * minute to send headers once the route is reachable.
 */
export const AI_STREAM_OPEN_MS = 60_000

/**
 * Fork a caller's abort signal into one that also fires on a deadline.
 *
 * `stop()` keeps working (the parent signal is chained through), and `settle()` disarms
 * the clock WITHOUT severing that chain — which is what lets the same signal bound the
 * open while leaving the stream that follows unbounded.
 *
 * Hand-rolled rather than AbortSignal.any(): this runs in whatever browser the user has
 * and in the test DOM, and a guard that throws where it is unsupported would take out
 * the request it exists to protect.
 */
export function deadlineSignal(
  parent: AbortSignal | undefined,
  ms: number
): { signal: AbortSignal; settle: () => void } {
  const ac = new AbortController()
  const relay = () => ac.abort(parent?.reason)
  if (parent) {
    if (parent.aborted) ac.abort(parent.reason)
    else parent.addEventListener('abort', relay, { once: true })
  }
  // Abort WITH the typed error, so the caller sees the same retryable "the reply never
  // arrived" outcome a truncated stream produces rather than a bare AbortError it would
  // have to read as a user cancel.
  const timer = setTimeout(() => ac.abort(new AiStreamInterruptedError()), ms)
  return {
    signal: ac.signal,
    /** The deadline is met — stop the clock.
     *
     *  Deliberately does NOT detach the parent relay: the body that arrives on this
     *  signal is read long after the open, and severing the chain here would leave Stop
     *  unable to cancel the very stream it was forked for. The listener is `once` and the
     *  parent controller is discarded when the run settles, so nothing accumulates. */
    settle: () => clearTimeout(timer)
  }
}

/**
 * Generic over the READ RESULT, not over the chunk type.
 *
 * The result is a union discriminated on `done`, so inferring from the chunk collapses
 * it to `T | undefined` and the guard stops accepting a real ReadableStreamDefaultReader
 * (and would strip callers' narrowing of `value` after `if (done) break`). Taking the
 * whole result as the parameter keeps both.
 */
interface ByteReader<R> {
  read(): Promise<R>
  cancel?(): Promise<unknown>
}

/**
 * Wrap a body reader so a stream that goes silent fails instead of hanging.
 *
 * On expiry the body is cancelled — which tears the request down, so the route's
 * stream-cancel handler settles the credit hold and (for a widget build) requeues the
 * turn for the background sweep — and the read rejects with AiStreamInterruptedError,
 * the same typed error a truncated stream raises. Callers therefore need no new error
 * branch: the turn surfaces as the retryable "the reply never arrived" card.
 */
export function stallGuarded<R>(reader: ByteReader<R>, stallMs: number = AI_STREAM_STALL_MS): ByteReader<R> {
  return {
    async read() {
      let timer: ReturnType<typeof setTimeout> | undefined
      // The deadline RESOLVES with a sentinel rather than rejecting. A rejecting racer
      // is a rejection nobody is subscribed to the moment the reader wins the race, so
      // it surfaces as an unhandled rejection — noise in the console for a guard whose
      // entire job is to make failures legible.
      const expired = new Promise<typeof STALLED>((resolve) => {
        timer = setTimeout(() => {
          // Tear the connection down before giving up: an abandoned reader leaves the
          // request open, and the route would keep spending the operator's key with
          // nobody left to read the result.
          void Promise.resolve(reader.cancel?.()).catch(() => {})
          resolve(STALLED)
        }, stallMs)
      })
      try {
        const winner = await Promise.race([reader.read(), expired])
        if (winner === STALLED) throw new AiStreamInterruptedError()
        return winner
      } finally {
        clearTimeout(timer)
      }
    },
    cancel: () => Promise.resolve(reader.cancel?.())
  }
}

/** Race marker for "the window elapsed" — see the note in read(). */
const STALLED = Symbol('ai-stream-stalled')
