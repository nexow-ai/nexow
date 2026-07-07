// Shared normalizer for connector-proxy upstream errors.
//
// Every HTTP venue proxy used to hand-roll the same `e.data?.<field> || e.message`
// chain into createError — copy-pasted a dozen times, each echoing the upstream
// body verbatim and unbounded into the client-facing statusMessage. That couples
// the client error surface to upstream wording and can reflect a large/multi-line
// upstream body wholesale. This centralizes the shape: it pulls a message from the
// assorted fields venues return, bounds it to one short line, and logs genuine
// upstream/transport failures server-side for diagnostics.
//
// It does NOT leak credentials: the caught $fetch error carries the upstream
// *response*, not the request body/headers the caller supplied. (The DB/vector
// proxies — postgres/clickhouse/qdrant — already have their own bespoke mappers
// with code→message tables and stay on those.)

interface UpstreamError {
  statusCode?: number
  status?: number
  data?: unknown
  message?: string
  statusMessage?: string
}

const MAX_MESSAGE_LEN = 300

/** Pull a human message out of the assorted shapes venues return, most-specific
 *  first (Binance `msg`, OANDA `errorMessage`, BitMEX/Kalshi nested `error.message`,
 *  the common `message`, TradeStation `Message`, OAuth `error_description`, or a
 *  bare string `error`). */
function extractUpstreamMessage(data: unknown): string | undefined {
  if (typeof data === 'string') return data || undefined
  if (!data || typeof data !== 'object') return undefined
  const d = data as Record<string, unknown>
  const nested = d.error && typeof d.error === 'object' ? (d.error as Record<string, unknown>).message : undefined
  return (
    (d.msg as string) ||
    (d.errorMessage as string) ||
    (nested as string) ||
    (d.message as string) ||
    (d.Message as string) ||
    (d.error_description as string) ||
    (typeof d.error === 'string' ? d.error : undefined) ||
    undefined
  )
}

/** First line, trimmed, capped — so a giant or multi-line upstream body can't be
 *  reflected (or logged) wholesale. */
function boundMessage(msg: string): string {
  const firstLine = (msg.split('\n')[0] ?? '').trim()
  return firstLine.length > MAX_MESSAGE_LEN ? firstLine.slice(0, MAX_MESSAGE_LEN) : firstLine
}

/** Build a bounded `{ statusCode, statusMessage }` for a caught upstream proxy
 *  error. `label` names the venue in the server log and seeds the fallback message
 *  (`"<label> request failed"`). Pass the result straight to `createError(...)`. */
export function proxyErrorResponse(err: unknown, label: string): { statusCode: number; statusMessage: string } {
  const e = (err ?? {}) as UpstreamError
  const statusCode = e.statusCode || e.status || 502
  const raw = extractUpstreamMessage(e.data) || e.message || e.statusMessage
  const statusMessage = raw ? boundMessage(raw) : `${label} request failed`
  // Only log genuine upstream/transport failures (5xx). Routine 4xx (bad key, bad
  // symbol) are the caller's own account state, already surfaced to them — logging
  // every one would just be noise.
  if (statusCode >= 500) console.warn(`[connector-proxy:${label}] ${statusCode}: ${statusMessage}`)
  return { statusCode, statusMessage }
}
