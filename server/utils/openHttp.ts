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

/**
 * Absolute cap on a response body we will buffer and hand back.
 *
 * This was 512 KB, which turned out to be the single hardest limit on what a widget
 * could visualize. It is smaller than one country-boundaries GeoJSON, smaller than a
 * month of USGS earthquakes, and far smaller than any real-world dataset query — so
 * "map every X since 2000" was not merely slow, it was structurally impossible, and
 * the only way to answer such a request was a hand-curated sample. 5 MB covers the
 * datasets people actually ask for while staying well inside a Workers isolate's
 * memory once the text + its parsed JSON are both live.
 */
const MAX_BODY_BYTES = 5 * 1024 * 1024
/** Cap on a request body a widget may POST (see OpenHttpRequest.body). Ample for a
 *  SPARQL/Overpass/GraphQL query (those run a few KB at most), small enough that this is
 *  not a bulk upload channel.
 *
 *  Deliberately matched to `MAX_BODY_BYTES.connection` in ./requestGuards: this route
 *  lives under /api/connections/*, so the guard middleware already 413s a larger body
 *  before it reaches here. Setting a bigger number here would be a lie — it could never
 *  be reached through the HTTP path. This check still earns its place for a server-side
 *  caller that invokes openHttpFetch() directly, bypassing the middleware. */
const MAX_REQUEST_BODY_BYTES = 32 * 1024
/** Upstream timeout. Short: a widget is a live UI, and a hung request is worse than none.
 *  Opt-in-able up to MAX_TIMEOUT_MS for a one-shot load — a big analytical query
 *  (Wikidata SPARQL across 25 years, a wide Overpass area) routinely runs past 10s, and
 *  before this it was indistinguishable from a broken endpoint. Polling widgets keep the
 *  short default, where a hung request really is worse than none. */
const TIMEOUT_MS = 10_000
const MAX_TIMEOUT_MS = 30_000
/** Cache bounds. Ten widgets polling one endpoint should make one request. */
const DEFAULT_CACHE_SECONDS = 15
const MAX_CACHE_SECONDS = 300

/** Request headers a widget may influence. Everything else — above all anything that could
 *  carry a credential — is dropped, so a generated widget cannot be tricked into
 *  authenticating as anybody. `content-type` is here only because a POST body is
 *  meaningless without it (a SPARQL endpoint needs
 *  `application/sparql-query`, a GraphQL one `application/json`). `x-tenant` names WHICH
 *  public dataset a multi-tenant API serves, not who is asking: LiveTrail (the timing of
 *  every UTMB race) answers 404 "X-Tenant not provided" without it, and its value
 *  (`mallorcabyutmb_2026`) is printed in the race site's own public JavaScript. */
const ALLOWED_HEADERS = new Set(['accept', 'accept-language', 'user-agent', 'content-type', 'x-tenant'])

/** How many redirects any of the three proxies (this one, ./openImage, ./openStream)
 *  will follow before giving up.
 *
 *  Was ONE, which is fewer than the real web uses: a CDN-backed asset routinely goes
 *  vanity host -> regional edge -> signed object URL, and the second hop was answered
 *  with `redirect: 'error'` — surfacing as a bare 502 that looked like a dead link.
 *  The number is small on purpose (a redirect LOOP is the thing being bounded, not
 *  legitimate chains), and every hop is re-validated by parseOpenHttpUrl, so a chain
 *  cannot walk from a public host into loopback or a metadata endpoint partway. */
export const MAX_REDIRECT_HOPS = 3

/** Fetch `url`, following up to MAX_REDIRECT_HOPS redirects and re-validating EVERY
 *  destination under the same SSRF rules as the original.
 *
 *  Shared by all three proxies so the hop budget, the re-validation and the
 *  loop refusal can never drift apart between them. `init.redirect` is always
 *  overridden — following redirects is this function's job, and letting a caller ask
 *  for `follow` would hand the browser runtime a chain nobody validated. */
export async function fetchFollowingRedirects(url: URL, init: RequestInit): Promise<Response> {
  let target = url
  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
    const res = await fetch(target, { ...init, redirect: 'manual' })
    if (res.status < 300 || res.status >= 400) return res
    const location = res.headers.get('location')
    if (!location) throw new OpenHttpError('The upstream redirected without a destination', 502)
    // Resolve relative to the hop we are ON, not the original — a relative Location on
    // the second host would otherwise re-point at the first.
    target = parseOpenHttpUrl(new URL(location, target).toString())
  }
  throw new OpenHttpError('The upstream redirected too many times', 502)
}

export interface OpenHttpRequest {
  url: string
  /** 'json' (default) parses and also returns the raw text; 'text' skips parsing;
   *  'binary' returns base64 + the upstream content-type and no text at all — the
   *  only mode that survives bytes that are not valid UTF-8 (a .glb model, a .wasm
   *  module, a font, a zip). See readBody. */
  as?: 'json' | 'text' | 'binary'
  headers?: Record<string, string>
  cacheSeconds?: number
  /** GET (default) or POST. POST exists for the query APIs that cannot express a real
   *  query in a URL — Overpass QL, GraphQL, SPARQL, ArcGIS `query` endpoints. It is NOT
   *  a new exfiltration channel: an arbitrary GET URL already carries whatever a widget
   *  wants to put in a query string, and every SSRF rule below applies identically. */
  method?: 'GET' | 'POST'
  /** Request body, POST only. String or JSON-serializable value. */
  body?: unknown
  /** Upstream timeout override in ms, clamped to [1000, MAX_TIMEOUT_MS]. */
  timeoutMs?: number
}

export interface OpenHttpResponse {
  status: number
  data: unknown
  text: string
  cached?: boolean
  /** `as: 'binary'` only — the body, base64-encoded, because the widget bridge is a
   *  postMessage channel and an ArrayBuffer round-trip is not worth the transfer
   *  semantics here. Absent for json/text. */
  base64?: string
  /** `as: 'binary'` only — the upstream's own content-type, which the widget needs to
   *  rebuild a Blob the browser will accept (a model loader and an <img> care). */
  contentType?: string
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

function safeHeaders(headers: Record<string, string> | undefined, hasBody = false): Record<string, string> {
  const out: Record<string, string> = {
    accept: 'application/json, text/plain;q=0.9, */*;q=0.8',
    // A default identifying UA (overridable via ALLOWED_HEADERS): open-data providers'
    // usage policies — Nominatim's above all — require callers to identify themselves,
    // and compliance must not depend on generated widget code remembering to send one.
    'user-agent': 'nexow-widget-proxy/1.0 (+https://nexow.ai)',
    // Only meaningful with a body, and defaulted so a widget POSTing JSON (the common
    // case: GraphQL, ArcGIS) does not have to remember the header.
    ...(hasBody ? { 'content-type': 'application/json' } : {})
  }
  for (const [k, v] of Object.entries(headers ?? {})) {
    const key = k.toLowerCase()
    if (!ALLOWED_HEADERS.has(key)) continue
    // content-type on a bodyless request is noise at best and changes how some
    // upstreams route at worst — drop it rather than forward it.
    if (key === 'content-type' && !hasBody) continue
    if (typeof v !== 'string' || v.length > 200) continue
    out[key] = v
  }
  return out
}

/**
 * Normalize a widget-supplied POST body to a string, or throw if it is too large.
 *
 * A string passes through untouched — that is what a SPARQL query or an Overpass QL
 * program is, and JSON-encoding it would corrupt it. Anything else is JSON-encoded,
 * which is what a GraphQL/ArcGIS caller means by passing an object.
 */
function encodeRequestBody(body: unknown): string | undefined {
  if (body === undefined || body === null) return undefined
  let text: string
  if (typeof body === 'string') {
    text = body
  } else {
    try {
      text = JSON.stringify(body)
    } catch {
      throw new OpenHttpError('That request body could not be serialized')
    }
  }
  if (text.length > MAX_REQUEST_BODY_BYTES) {
    throw new OpenHttpError('That request body is too large for a widget to send', 413)
  }
  return text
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
  /** Retained body size, so eviction can bound MEMORY rather than entry count. */
  bytes: number
}

const _cache = new Map<string, CacheEntry>()
const _inflight = new Map<string, Promise<OpenHttpResponse>>()
/**
 * Bound the cache so a widget generating unique URLs cannot grow it without limit.
 *
 * This is now a BYTE budget, not only an entry count. 200 entries was a safe bound
 * while a body could not exceed 512 KB; at the 5 MB cap it is not — 200 × 5 MB is a
 * gigabyte of retained response text, enough to take the isolate down on a handful of
 * large-dataset widgets. The entry cap stays as a secondary bound so a flood of tiny
 * responses still cannot grow the map without limit.
 */
const MAX_CACHE_BYTES = 32 * 1024 * 1024
const MAX_CACHE_ENTRIES = 200

function cacheKey(url: string, headers: Record<string, string>): string {
  // x-tenant picks the dataset, so two tenants on one URL are two different responses.
  return `${url} ${headers.accept ?? ''} ${headers['accept-language'] ?? ''} ${headers['x-tenant'] ?? ''}`
}

function pruneCache(): void {
  let bytes = 0
  for (const entry of _cache.values()) bytes += entry.bytes
  // Oldest-first: Map preserves insertion order, and entries are re-inserted on write.
  for (const [key, entry] of _cache) {
    if (bytes <= MAX_CACHE_BYTES && _cache.size <= MAX_CACHE_ENTRIES) break
    _cache.delete(key)
    bytes -= entry.bytes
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
  const method = req.method === 'POST' ? 'POST' : 'GET'
  const body = method === 'POST' ? encodeRequestBody(req.body) : undefined
  const headers = safeHeaders(req.headers, body !== undefined)
  const timeoutMs = Math.min(MAX_TIMEOUT_MS, Math.max(1000, req.timeoutMs ?? TIMEOUT_MS))
  // A POST is never cached or coalesced. Two POSTs to one URL are two different
  // questions (the query is in the BODY, which is not part of the cache key), so
  // serving one from the other's answer would be silently wrong — the exact class of
  // bug that is hardest to notice, since the response looks perfectly valid.
  const ttlMs = method === 'POST'
    ? 0
    : Math.min(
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
    const timer = setTimeout(() => ac.abort(), timeoutMs)
    try {
      // Never follow a redirect into somewhere the URL rules just rejected: a 302 to
      // http://169.254.169.254 would otherwise walk straight past every check above.
      // fetchFollowingRedirects re-validates every hop for exactly that reason. The
      // body is replayed on each hop: a 307/308 preserves the method by definition,
      // and dropping it would turn a real query into an empty one that "succeeds"
      // with the wrong answer.
      const res = await fetchFollowingRedirects(url, {
        method,
        headers,
        ...(body !== undefined ? { body } : {}),
        signal: ac.signal
      })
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
    // A binary response carries no text, so sizing the cache by text alone would book
    // a multi-megabyte model as costing nothing and let the cache grow unbounded.
    _cache.set(key, { at: Date.now(), ttlMs, value, bytes: value.text.length || value.base64?.length || 0 })
    pruneCache()
  }
  return value
}

/** Base64 for an arbitrary body. Chunked because `String.fromCharCode(...bytes)` on a
 *  multi-megabyte array blows the argument limit and throws — a failure that only
 *  shows up on the large files this mode exists to carry. */
function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(binary)
}

/** Read a capped body and, when asked, parse it as JSON (falling back to text). */
async function readBody(res: Response, as: 'json' | 'text' | 'binary' | undefined): Promise<OpenHttpResponse> {
  const declared = Number(res.headers.get('content-length') ?? '0')
  if (declared > MAX_BODY_BYTES) {
    throw new OpenHttpError('That response is too large for a widget to load', 413)
  }

  // Binary is read as bytes and never as text. res.text() decodes as UTF-8, which
  // silently replaces every invalid sequence with U+FFFD — so a .glb or .wasm read
  // through the json/text path arrives corrupted rather than failing, and the loader
  // that consumes it reports a confusing parse error about a file that was fine.
  if (as === 'binary') {
    const buf = await res.arrayBuffer()
    if (buf.byteLength > MAX_BODY_BYTES) {
      throw new OpenHttpError('That response is too large for a widget to load', 413)
    }
    return {
      status: res.status,
      data: null,
      text: '',
      base64: toBase64(buf),
      contentType: (res.headers.get('content-type') || 'application/octet-stream').split(';')[0]!.trim().toLowerCase()
    }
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
