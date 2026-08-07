// The open-API fetch behind ctx.data.http(): the ONE place a widget's request for public
// data leaves this server.
//
// Widget code has no network of its own — the sandbox sets `connect-src 'none'`, so fetch,
// XHR, WebSocket, EventSource and sendBeacon all fail inside the iframe. That lock is
// deliberate and stays: an AI-authored module must not be able to phone home with whatever
// it was shown (account balances, positions, SQL rows). But it left widgets unable to read
// ANY public endpoint the connector registry doesn't cover, which is a large share of what
// people actually ask for. So the request goes the same way market data does: the widget
// asks the host, the host asks this, and the sandbox never opens.
//
// Because the URL comes from model-written code, this is an SSRF boundary. The rules below
// are enforced here, server-side, and are not overridable by the caller.

/** Absolute cap on a response body we will buffer and hand back. */
const MAX_BODY_BYTES = 512 * 1024
/** Upstream timeout. Short: a widget is a live UI, and a hung request is worse than none. */
const TIMEOUT_MS = 10_000
/** Cache bounds. Ten widgets polling one endpoint should make one request. */
const DEFAULT_CACHE_SECONDS = 15
const MAX_CACHE_SECONDS = 300

/** Request headers a widget may influence. Everything else — above all anything that could
 *  carry a credential — is dropped, so a generated widget cannot be tricked into
 *  authenticating as anybody. */
const ALLOWED_HEADERS = new Set(['accept', 'accept-language', 'user-agent'])

export interface OpenHttpRequest {
  url: string
  as?: 'json' | 'text'
  headers?: Record<string, string>
  cacheSeconds?: number
}

export interface OpenHttpResponse {
  status: number
  data: unknown
  text: string
  cached?: boolean
}

export class OpenHttpError extends Error {
  constructor(message: string, readonly statusCode = 400) {
    super(message)
    this.name = 'OpenHttpError'
  }
}

/**
 * Hostnames and IP forms that must never be reachable. A URL from generated code pointing
 * at the loopback interface, the private RFC1918 ranges, link-local space, or a cloud
 * metadata service would turn this proxy into a window onto our own infrastructure —
 * the classic SSRF pivot. DNS names that RESOLVE into those ranges are a deeper problem
 * (rebinding); the platform's egress rules are the backstop for that, and this is the
 * layer that removes the trivially-reachable cases.
 */
const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data'
])

function isBlockedIpv4Dotted(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!m) return false
  const [a, b] = [Number(m[1]), Number(m[2])]
  if (a === 0 || a === 10 || a === 127) return true // this-network, private, loopback
  if (a === 169 && b === 254) return true // link-local + AWS/GCP metadata (169.254.169.254)
  if (a === 172 && b >= 16 && b <= 31) return true // private
  if (a === 192 && b === 168) return true // private
  if (a === 100 && b >= 64 && b <= 127) return true // carrier-grade NAT
  if (a >= 224) return true // multicast / reserved
  return false
}

/**
 * Decode an IPv4-mapped IPv6 literal (`::ffff:a.b.c.d`, written as a URL host
 * or already hex-normalized to `::ffff:7f00:1`) back to its embedded
 * dotted-quad IPv4 address, or null if `host` isn't that form.
 *
 * WHY THIS EXISTS: `new URL('https://[::ffff:127.0.0.1]/').hostname` normalizes
 * to `[::ffff:7f00:1]` — the compressed HEX form, never the dotted form — and a
 * real `fetch()` for that host connects to plain IPv4 127.0.0.1 on the wire. The
 * IPv4 dotted-quad blocklist above never saw a dotted quad to match against, so
 * `https://[::ffff:169.254.169.254]/...` (or any other blocked IPv4 wrapped this
 * way) sailed straight past isBlockedIpLiteral — confirmed live: a raw listener
 * on 127.0.0.1 answered a `fetch()` for `https://[::ffff:127.0.0.1]/`.
 *
 * Deliberately does NOT also treat a bare `::xxxx:yyyy` (no `ffff:` prefix —
 * the older, ambiguous "IPv4-compatible" form) as IPv4: `::ffff:` is the
 * unambiguous, RFC-current IPv4-mapped marker every real HTTP stack honors,
 * while a bare `::` prefix is indistinguishable from an ordinary compressed
 * IPv6 address (e.g. `::abcd:1234`) — treating it as IPv4 would false-positive
 * on legitimate public IPv6 hosts.
 */
function decodeIpv4MappedIpv6(v6: string): string | null {
  const hex = /^(?:0*:){2}0*ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(v6)
  if (!hex) return null
  const hi = parseInt(hex[1]!, 16)
  const lo = parseInt(hex[2]!, 16)
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`
}

function isBlockedIpLiteral(host: string): boolean {
  // IPv6 loopback / unique-local / link-local (bracketed in URLs).
  const v6 = host.replace(/^\[|\]$/g, '').toLowerCase()
  if (v6 === '::1' || v6 === '::') return true
  if (/^f[cd][0-9a-f]{2}:/.test(v6)) return true // fc00::/7 unique-local
  if (/^fe80:/.test(v6)) return true // link-local
  const mapped = decodeIpv4MappedIpv6(v6)
  if (mapped && isBlockedIpv4Dotted(mapped)) return true
  return isBlockedIpv4Dotted(host)
}

/** Validate and normalize a widget-supplied URL, or throw a user-legible reason. */
export function parseOpenHttpUrl(raw: string): URL {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new OpenHttpError('That is not a valid absolute URL')
  }
  // https only: plaintext http would let a network observer both read and REWRITE the data a
  // widget renders, and non-http schemes (file:, data:, gopher:) are pure attack surface.
  if (url.protocol !== 'https:') {
    throw new OpenHttpError('Only https URLs can be fetched')
  }
  const host = url.hostname.toLowerCase()
  if (BLOCKED_HOSTNAMES.has(host) || host.endsWith('.localhost') || host.endsWith('.internal')) {
    throw new OpenHttpError('That host is not reachable from widgets')
  }
  if (isBlockedIpLiteral(host)) {
    throw new OpenHttpError('That host is not reachable from widgets')
  }
  // Credentials in the URL would be forwarded upstream — refuse rather than strip, so the
  // widget author sees the problem instead of silently getting an unauthenticated response.
  if (url.username || url.password) {
    throw new OpenHttpError('Remove the credentials from the URL — widget fetches are keyless')
  }
  return url
}

function safeHeaders(headers: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {
    accept: 'application/json, text/plain;q=0.9, */*;q=0.8',
    // A default identifying UA (overridable via ALLOWED_HEADERS): open-data providers'
    // usage policies — Nominatim's above all — require callers to identify themselves,
    // and compliance must not depend on generated widget code remembering to send one.
    'user-agent': 'nexow-widget-proxy/1.0 (+https://nexow.ai)'
  }
  for (const [k, v] of Object.entries(headers ?? {})) {
    const key = k.toLowerCase()
    if (!ALLOWED_HEADERS.has(key)) continue
    if (typeof v !== 'string' || v.length > 200) continue
    out[key] = v
  }
  return out
}

// ---------------------------------------------------------------------------------
// Cache + in-flight coalescing.
//
// The codegen prompt tells widgets to poll on an interval, and a dashboard can hold many
// widgets. Without this, ten widgets watching one public endpoint would make ten requests
// per tick — hammering someone else's API on our shared egress IP, which is how an app gets
// its whole IP range banned. Keyed by URL + the headers that can change the response.
// ---------------------------------------------------------------------------------

interface CacheEntry {
  at: number
  ttlMs: number
  value: OpenHttpResponse
}

const _cache = new Map<string, CacheEntry>()
const _inflight = new Map<string, Promise<OpenHttpResponse>>()
/** Bound the map so a widget generating unique URLs cannot grow it without limit. */
const MAX_CACHE_ENTRIES = 200

function cacheKey(url: string, headers: Record<string, string>): string {
  return `${url} ${headers.accept ?? ''} ${headers['accept-language'] ?? ''}`
}

function pruneCache(): void {
  if (_cache.size <= MAX_CACHE_ENTRIES) return
  // Oldest-first: Map preserves insertion order, and entries are re-inserted on write.
  const excess = _cache.size - MAX_CACHE_ENTRIES
  let i = 0
  for (const key of _cache.keys()) {
    if (i++ >= excess) break
    _cache.delete(key)
  }
}

/** Test hook: drop the cache between cases. */
export function __resetOpenHttpCache(): void {
  _cache.clear()
  _inflight.clear()
}

/**
 * Fetch a public endpoint on a widget's behalf.
 *
 * A non-2xx upstream status is RETURNED rather than thrown, so a widget can render "the API
 * said 404" instead of dying with an opaque failure. Only our own refusals (a blocked URL, a
 * timeout, an oversized body) throw.
 */
export async function openHttpFetch(req: OpenHttpRequest): Promise<OpenHttpResponse> {
  const url = parseOpenHttpUrl(req.url)
  const headers = safeHeaders(req.headers)
  const ttlMs = Math.min(
    MAX_CACHE_SECONDS,
    Math.max(0, req.cacheSeconds ?? DEFAULT_CACHE_SECONDS)
  ) * 1000
  const key = cacheKey(url.toString(), headers)

  if (ttlMs > 0) {
    const hit = _cache.get(key)
    if (hit && Date.now() - hit.at < hit.ttlMs) {
      return { ...hit.value, cached: true }
    }
    // Somebody else is already asking for exactly this — join them instead of duplicating.
    const flying = _inflight.get(key)
    if (flying) return { ...(await flying), cached: true }
  }

  const run = (async (): Promise<OpenHttpResponse> => {
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), TIMEOUT_MS)
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers,
        signal: ac.signal,
        // Never follow a redirect into somewhere the URL rules just rejected: a 302 to
        // http://169.254.169.254 would otherwise walk straight past every check above.
        redirect: 'manual'
      })

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location')
        if (!location) throw new OpenHttpError('The upstream redirected without a destination', 502)
        // Re-validate the destination under the same rules, then follow exactly once.
        const next = parseOpenHttpUrl(new URL(location, url).toString())
        const hop = await fetch(next, { method: 'GET', headers, signal: ac.signal, redirect: 'error' })
        return await readBody(hop, req.as)
      }
      return await readBody(res, req.as)
    } catch (err) {
      if (err instanceof OpenHttpError) throw err
      if (ac.signal.aborted) throw new OpenHttpError('The upstream API did not respond in time', 504)
      throw new OpenHttpError(err instanceof Error ? err.message : 'The request failed', 502)
    } finally {
      clearTimeout(timer)
      _inflight.delete(key)
    }
  })()

  if (ttlMs > 0) _inflight.set(key, run)
  const value = await run
  if (ttlMs > 0) {
    _cache.set(key, { at: Date.now(), ttlMs, value })
    pruneCache()
  }
  return value
}

/** Read a capped body and, when asked, parse it as JSON (falling back to text). */
async function readBody(res: Response, as: 'json' | 'text' | undefined): Promise<OpenHttpResponse> {
  const declared = Number(res.headers.get('content-length') ?? '0')
  if (declared > MAX_BODY_BYTES) {
    throw new OpenHttpError('That response is too large for a widget to load', 413)
  }
  const raw = await res.text()
  // Content-Length is a hint, not a guarantee (chunked/gzipped responses omit it) — check the
  // real size too, so a streaming endpoint cannot blow past the cap.
  //
  // This used to TRUNCATE to the cap and carry on. The truncated JSON then failed to parse and
  // fell through to `data: null` with the upstream's 200 status — indistinguishable from "the
  // API returned nothing", so a widget rendered an empty state instead of an error. USGS's
  // earthquake feeds hit this exactly (the monthly feed is megabytes and sends no
  // content-length), and "no earthquakes" is a very believable wrong answer. The declared-size
  // branch above already 413s for the same condition; a missing header is an implementation
  // detail, not a different outcome.
  if (raw.length > MAX_BODY_BYTES) {
    throw new OpenHttpError('That response is too large for a widget to load', 413)
  }

  let data: unknown = null
  if (as !== 'text') {
    try {
      data = JSON.parse(raw)
    } catch {
      // Not JSON. `as: 'json'` is a preference, not an assertion about someone else's API —
      // hand back the text and let the widget decide.
      data = null
    }
  }
  return { status: res.status, data, text: raw }
}
