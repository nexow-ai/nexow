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
// It does NOT leak credentials. The caught $fetch error carries the upstream
// *response*, not the request body/headers the caller supplied — but its
// `message` embeds the outbound URL, and for the query-param venues that URL
// carries the caller's key, so every message is run through redactUrls() before
// it is shown or logged. (The DB/vector proxies — postgres/clickhouse/qdrant —
// already have their own bespoke mappers with code→message tables and stay on
// those.)

interface UpstreamError {
  statusCode?: number
  status?: number
  data?: unknown
  message?: string
  statusMessage?: string
}

const MAX_MESSAGE_LEN = 300

/** Pull a human message out of the assorted shapes venues return, most-specific
 *  first (Binance `msg`, OANDA `errorMessage`, Plaid `error_message`, BitMEX/Kalshi nested `error.message`,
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
    // Plaid: { error_code, error_message }.
    (d.error_message as string) ||
    (nested as string) ||
    (d.message as string) ||
    (d.Message as string) ||
    (d.error_description as string) ||
    (typeof d.error === 'string' ? d.error : undefined) ||
    undefined
  )
}

/**
 * Scrub any URL query string out of a message before it is shown or logged.
 *
 * This is not hypothetical tidying. When an upstream error carries no extractable
 * message we fall through to `e.message`, and an ofetch FetchError's message is
 * `[GET] "<full outbound url>": <status> <statusText>` — for the query-param
 * venues (eodhd `api_token`, finnhub `token`, intrinio `api_key`, twelve-data
 * `apikey`) that URL still holds the CALLER'S OWN BYOK secret. It reached the
 * client-facing statusMessage and, at >= 500, the server log. Triggers on
 * empty-body 429s and on bodies whose fields the extractor does not know.
 */
function redactUrls(msg: string): string {
  return msg.replace(/(https?:\/\/[^\s"'<>]+)/gi, (url) => {
    const cut = url.search(/[?#]/)
    return cut === -1 ? url : `${url.slice(0, cut)}?<redacted>`
  })
}

/** First line, trimmed, capped, credential-free — so a giant or multi-line
 *  upstream body can't be reflected (or logged) wholesale, and a URL carrying the
 *  caller's key can't be reflected at all. */
function boundMessage(msg: string): string {
  const firstLine = (redactUrls(msg).split('\n')[0] ?? '').trim()
  // CloudFront / nginx HTML block pages start with <!DOCTYPE or <html — never
  // useful as a statusMessage (and used to surface as garbage in the connect UI).
  const head = firstLine.slice(0, 32).toLowerCase()
  if (head.startsWith('<!doctype') || head.startsWith('<html')) return ''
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
