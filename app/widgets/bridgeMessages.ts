// The host<->sandbox postMessage boundary is the single seam where untrusted,
// AI-generated widget code reaches BYOK-keyed provider/IndexedDB calls. This types
// the inbound (iframe -> host) messages a WIDGET sends as a discriminated union
// and validates them at the dispatch seam, so a malformed or foreign message is
// rejected instead of being cast straight through with `as`. (Link-mode iframes
// speak a different small protocol handled in LinksRuntime.) (SCALABILITY #42)

import type { DataParams } from '~/connectors/contract'

export type BridgeMessage =
  | { type: 'contextmenu'; x: unknown; y: unknown }
  | { type: 'dblclick' }
  | { type: 'log'; level?: unknown; message?: unknown }
  | { type: 'error'; message?: unknown }
  | { type: 'ready' }
  | { type: 'bus:emit'; topic: unknown; payload?: unknown }
  | { type: 'state:set'; state?: unknown }
  | { type: 'data:request'; reqId: unknown; method: unknown; params?: unknown }
  | { type: 'data:subscribe'; subId: unknown; params: DataParams }
  | { type: 'data:unsubscribe'; subId: unknown }

export type BridgeMessageType = BridgeMessage['type']

const KNOWN_TYPES: ReadonlySet<string> = new Set<BridgeMessageType>([
  'contextmenu',
  'dblclick',
  'log',
  'error',
  'ready',
  'bus:emit',
  'state:set',
  'data:request',
  'data:subscribe',
  'data:unsubscribe'
])

/**
 * Validate an inbound postMessage payload: it must carry the `__nexow` marker and
 * a known message type. Returns the narrowed message, or null to reject (foreign
 * origin, replay, or a type the host doesn't handle). Cheap and hand-rolled — no
 * schema library in the hot postMessage path.
 */
export function parseBridgeMessage(data: unknown): BridgeMessage | null {
  if (!data || typeof data !== 'object') return null
  const m = data as Record<string, unknown>
  if (m.__nexow !== true || typeof m.type !== 'string' || !KNOWN_TYPES.has(m.type)) return null
  return m as unknown as BridgeMessage
}
