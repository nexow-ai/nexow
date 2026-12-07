// The host-initiated request/reply calls into a running frame — "Download image"
// captures, Terminal evaluations and Stats-tab perf probes — plus the network
// meter the probes report. One per bridge (per running iframe); useWidgetBridge
// merges `handlers` (the frame's replies) into its dispatch map, meters replies
// in its post() choke point, and fails anything still pending on dispose.
import { boundedWidgetJson } from '~/widgets/widgetActions'
import { roughByteSize } from '~/widgets/stats/size'
import { venueIdFromDataParams } from '~/monitor/connectorStats'
import type { WidgetPerfProbe } from '~/widgets/stats/types'
import { EVAL_KINDS, type BridgeContext, type BridgeHandlers, type WidgetEvalResult } from '~/widgets/bridge/helpers'

export function createBridgeRpc(ctx: BridgeContext) {
  const { opts, post, isRepl } = ctx

  const actionCalls = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; clear: () => void }>()
  let actionSeq = 0
  function actionRequest(action?: string, input?: unknown, signal?: AbortSignal): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) { reject(new DOMException('Action cancelled', 'AbortError')); return }
      if (!opts.iframe()?.contentWindow || isRepl()) { reject(new Error('Widget is not running')); return }
      const reqId = ++actionSeq
      const cancel = () => {
        post({ type: 'actions:cancel', reqId })
        actionCalls.get(reqId)?.clear()
        reject(new DOMException('Widget action cancelled or timed out', 'AbortError'))
      }
      const timer = setTimeout(cancel, 15000)
      const clear = () => { clearTimeout(timer); signal?.removeEventListener('abort', cancel); actionCalls.delete(reqId) }
      actionCalls.set(reqId, {resolve, reject, clear})
      signal?.addEventListener('abort', cancel, {once:true})
      try { post({type:'actions:request', reqId, action, input:boundedWidgetJson(input,8000)}) }
      catch (error) { clear(); reject(error) }
    })
  }

  // In-flight "Download image" captures, keyed by a host-side reqId the iframe
  // echoes back on 'capture:result'. Each carries a timeout so a wedged capture
  // (CDN import stall, tainted canvas) rejects instead of hanging the caller.
  type CaptureResult = { dataUrl: string; width: number; height: number }
  const pendingCaptures = new Map<
    number,
    { resolve: (r: CaptureResult) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
  >()
  let captureSeq = 0
  const CAPTURE_TIMEOUT_MS = 20000

  function settleCapture(reqId: number, fn: (p: NonNullable<ReturnType<typeof pendingCaptures.get>>) => void) {
    const p = pendingCaptures.get(reqId)
    if (!p) return
    clearTimeout(p.timer)
    pendingCaptures.delete(reqId)
    fn(p)
  }

  // Ask the live iframe to rasterize its own #root to a PNG (the opaque-origin
  // sandbox is the only context that can read that DOM). opts.pixelRatio bakes in
  // devicePixelRatio × the widget's zoom; opts.backgroundColor fills behind
  // transparent content. Resolves with a data URL + the source pixel size.
  function capture(req: { pixelRatio: number; backgroundColor?: string }): Promise<CaptureResult> {
    return new Promise<CaptureResult>((resolve, reject) => {
      if (!opts.iframe()?.contentWindow) {
        reject(new Error('Widget is not running'))
        return
      }
      const reqId = ++captureSeq
      const timer = setTimeout(() => {
        settleCapture(reqId, (p) => p.reject(new Error('Capture timed out')))
      }, CAPTURE_TIMEOUT_MS)
      pendingCaptures.set(reqId, { resolve, reject, timer })
      post({ type: 'capture:request', reqId, opts: { pixelRatio: req.pixelRatio, backgroundColor: req.backgroundColor } })
    })
  }

  // In-flight Terminal commands. Same shape as captures — host allocates the
  // reqId, the iframe echoes it on 'eval:result' — but its OWN map, so a numeric
  // collision with captureSeq can never cross-match a reply to the wrong caller.
  const pendingEvals = new Map<
    number,
    { resolve: (r: WidgetEvalResult) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
  >()
  let evalSeq = 0
  // Deliberately longer than CAPTURE_TIMEOUT_MS: a terminal line legitimately
  // awaits a slow ctx.data.http or venue round trip, and the only cost of waiting
  // is a spinner. It exists so a never-settling promise (or a wedged frame) hands
  // the input back instead of locking it forever.
  const EVAL_TIMEOUT_MS = 30000

  function settleEval(reqId: number, fn: (p: NonNullable<ReturnType<typeof pendingEvals.get>>) => void) {
    const p = pendingEvals.get(reqId)
    if (!p) return
    clearTimeout(p.timer)
    pendingEvals.delete(reqId)
    fn(p)
  }

  /** Run one command inside the Terminal's sandbox. Repl bridges only. */
  function evaluate(source: string): Promise<WidgetEvalResult> {
    return new Promise<WidgetEvalResult>((resolve, reject) => {
      if (!isRepl()) {
        reject(new Error('evaluate() is only available on a mode:"repl" bridge'))
        return
      }
      if (!opts.iframe()?.contentWindow) {
        reject(new Error('Terminal is not running'))
        return
      }
      const reqId = ++evalSeq
      const timer = setTimeout(() => {
        settleEval(reqId, (p) => p.reject(new Error('Evaluation timed out')))
      }, EVAL_TIMEOUT_MS)
      pendingEvals.set(reqId, { resolve, reject, timer })
      // Named `source`, never `code`, so it can't be confused with the module
      // code an 'init' carries.
      post({ type: 'eval:request', reqId, source })
    })
  }

  // --- runtime metrics (Stats tab) ------------------------------------------
  //
  // Network is counted HERE, not in the sandbox: the CSP allows the widget no
  // direct egress, so every byte of ctx.data traffic crosses this bridge as a
  // data:request/response pair (plus data:tick for live streams). The sandbox
  // half of a probe (frame cost, loop lag, DOM/state footprint) travels over
  // 'perf:request' → 'perf:result'; both halves reset when a probe settles, so
  // consecutive probes are non-overlapping deltas. Element loads (images/tiles)
  // are counted sandbox-side — see resStats in sandbox.ts.
  const netStats = { reqs: 0, inBytes: 0, outBytes: 0, latMs: 0, latN: 0 }
  const netPending = new Map<number, { startedAt: number; method: string; venueId: string; outBytes: number }>()
  const pendingPerf = new Map<
    number,
    { resolve: (r: WidgetPerfProbe) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
  >()
  let perfSeq = 0
  // Short on purpose: a probe is answered synchronously by the sandbox's message
  // handler; if it hasn't come back in 3s the frame is wedged or gone, and the
  // sampler just skips the tick.
  const PERF_TIMEOUT_MS = 3000

  function settlePerf(reqId: number, fn: (p: NonNullable<ReturnType<typeof pendingPerf.get>>) => void) {
    const p = pendingPerf.get(reqId)
    if (!p) return
    clearTimeout(p.timer)
    pendingPerf.delete(reqId)
    fn(p)
  }

  function noteNetRequest(reqId: unknown, params: unknown, method?: string): void {
    if (typeof reqId !== 'number') return
    netStats.reqs++
    const outBytes = roughByteSize(params)
    netStats.outBytes += outBytes
    // Bounded like pendingDataCalls: a request that never gets answered must not
    // grow this map for the tab's lifetime.
    if (netPending.size > 256) netPending.clear()
    const meth = typeof method === 'string' && method ? method : 'data'
    netPending.set(reqId, {
      startedAt: performance.now(),
      method: meth,
      venueId: venueIdFromDataParams(meth, params),
      outBytes
    })
  }

  /** Pull one metrics delta from the live iframe (Stats tab sampler). */
  function perfProbe(options?: { audit?: boolean }): Promise<WidgetPerfProbe> {
    return new Promise<WidgetPerfProbe>((resolve, reject) => {
      if (!opts.iframe()?.contentWindow) {
        reject(new Error('Widget is not running'))
        return
      }
      const reqId = ++perfSeq
      const timer = setTimeout(() => {
        settlePerf(reqId, (p) => p.reject(new Error('Perf probe timed out')))
      }, PERF_TIMEOUT_MS)
      pendingPerf.set(reqId, { resolve, reject, timer })
      post({ type: 'perf:request', reqId, audit: options?.audit === true })
    })
  }

  /** dispose(): no caller may be left awaiting a frame that is gone. */
  function failPending(): void {
    for (const pending of [...actionCalls.values()]) { pending.clear(); pending.reject(new Error('Widget closed')) }
    // Fail any capture still in flight so its caller's promise never dangles.
    for (const reqId of [...pendingCaptures.keys()]) {
      settleCapture(reqId, (p) => p.reject(new Error('Widget closed')))
    }
    // Same for a Terminal command still awaiting its reply.
    for (const reqId of [...pendingEvals.keys()]) {
      settleEval(reqId, (p) => p.reject(new Error('Terminal closed')))
    }
    // And for a metrics probe: the sampler's .catch() treats this as a skipped tick.
    for (const reqId of [...pendingPerf.keys()]) {
      settlePerf(reqId, (p) => p.reject(new Error('Widget closed')))
    }
  }

  const handlers: Pick<BridgeHandlers, 'capture:result' | 'eval:result' | 'perf:result' | 'actions:result'> = {
    'capture:result'(m) {
      const reqId = Number(m.reqId)
      settleCapture(reqId, (p) => {
        if (m.error) p.reject(new Error(String(m.error)))
        else
          p.resolve({
            dataUrl: String(m.dataUrl ?? ''),
            width: Number(m.width) || 0,
            height: Number(m.height) || 0
          })
      })
    },
    'eval:result'(m) {
      settleEval(Number(m.reqId), (p) => p.resolve({
        ok: m.ok !== false,
        value: String(m.value ?? ''),
        kind: EVAL_KINDS.has(String(m.kind) as WidgetEvalResult['kind'])
          ? (String(m.kind) as WidgetEvalResult['kind'])
          : 'object'
      }))
    },
    'actions:result'(m) {
      const call = actionCalls.get(Number(m.reqId))
      if (!call) return
      call.clear()
      if (m.error) call.reject(new Error(String(m.error).slice(0,600)))
      else { try { call.resolve(boundedWidgetJson(m.result,16000)) } catch (error) { call.reject(error as Error) } }
    },
    'perf:result'(m) {
      settlePerf(Number(m.reqId), (p) => {
        const s = (m.sample && typeof m.sample === 'object' ? m.sample : {}) as Record<string, unknown>
        const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)
        p.resolve({
          winMs: num(s.winMs),
          rafMs: num(s.rafMs),
          rafFrames: num(s.rafFrames),
          rafMaxMs: num(s.rafMaxMs),
          loopLagMs: num(s.loopLagMs),
          heapBytes: typeof s.heapBytes === 'number' && Number.isFinite(s.heapBytes) && s.heapBytes > 0 ? s.heapBytes : null,
          horizontalOverflow: s.horizontalOverflow === true,
          smallTargets: num(s.smallTargets),
          lowContrast: num(s.lowContrast),
          tinyText: num(s.tinyText),
          offThemeBg: s.offThemeBg === true,
          rendered: typeof s.rendered === 'boolean' ? s.rendered : undefined,
          domNodes: num(s.domNodes),
          stateBytes: num(s.stateBytes),
          resCount: num(s.resCount),
          resMs: num(s.resMs),
          netReqs: netStats.reqs,
          netInBytes: netStats.inBytes,
          netOutBytes: netStats.outBytes,
          netLatMs: netStats.latN > 0 ? netStats.latMs / netStats.latN : null,
          paused: s.paused === true
        })
        // Reset with the sandbox half so both sides of the next probe cover the
        // same window.
        netStats.reqs = 0; netStats.inBytes = 0; netStats.outBytes = 0
        netStats.latMs = 0; netStats.latN = 0
      })
    }
  }

  return { handlers, actionRequest, capture, evaluate, perfProbe, netStats, netPending, noteNetRequest, failPending }
}
