// What a widget may do when it runs for a SPECTATOR: someone watching another person's
// screen in a community room (0212). The widget's code is the screen owner's, and it would
// otherwise run with the spectator's own connections, AI, wallet and storage.
//
// So a spectator's sandbox gets market reads only — candles, feeds, option chains, through
// the same public proxies everyone's previews use — plus the harmless chrome messages (boot,
// logs, focus, the screen's own wires). Everything that touches the spectator's accounts,
// keys, money or storage is refused: requests get an error answer (so the widget's promise
// settles instead of hanging), fire-and-forget messages are dropped.

/** data:request methods a spectator's widget may call: public market reads. */
export const SPECTATOR_DATA_METHODS = new Set(['history', 'feed', 'optionsChain'])

/** Messages that are chrome or local wiring, never the spectator's data. */
const SPECTATOR_OK = new Set([
  'ready', 'boot:done', 'error', 'log', 'contextmenu', 'focus', 'keydown',
  'capture:result', 'eval:result', 'perf:result', 'bus:emit', 'data:subscribe', 'data:unsubscribe'
])

/** The response message a refused request is answered with. */
const RESPONSE_OF: Record<string, string> = {
  'backend:call': 'backend:response',
  'db:query': 'db:response',
  'app:request': 'app:response',
  'realtime:subscribe': 'realtime:response',
  'realtime:publish': 'realtime:response',
  'realtime:presence': 'realtime:response'
}

export const SPECTATOR_REFUSAL = 'Not available while watching a room screen'

export type SpectatorVerdict = { allow: true } | { allow: false, reply: Record<string, unknown> | null }

/** Let a spectator's widget message through, or refuse it (with the answer to post). Pure. */
export function spectatorVerdict(m: { type: string, reqId?: unknown, method?: unknown }): SpectatorVerdict {
  if (m.type === 'data:request') {
    return typeof m.method === 'string' && SPECTATOR_DATA_METHODS.has(m.method)
      ? { allow: true }
      : { allow: false, reply: { type: 'data:response', reqId: m.reqId, error: SPECTATOR_REFUSAL } }
  }
  if (SPECTATOR_OK.has(m.type)) return { allow: true }
  const response = RESPONSE_OF[m.type] ?? (m.type.endsWith(':request') ? m.type.replace(/:request$/, ':response') : null)
  if (response && m.reqId !== undefined) return { allow: false, reply: { type: response, reqId: m.reqId, error: SPECTATOR_REFUSAL } }
  return { allow: false, reply: null }
}
