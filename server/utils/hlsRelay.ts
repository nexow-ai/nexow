// Server-assisted fallback for a live HLS stream a widget's browser can't reach
// directly — most commonly because the upstream's CORS policy doesn't allow our
// origin (public live-camera/news streams are usually built for THEIR OWN player,
// not arbitrary embedding). The client (MediaEmbed.vue) tries hls.js against the
// stream's real URL first; only on a fatal load error does it fall back to routing
// every request — manifest, nested playlists, segments, key files — through this
// relay, at which point CORS is no longer the browser's problem: the fetch happens
// server-to-server.
//
// HLS is a tree of requests, not one file: the top-level "master" playlist lists
// variant playlists (one per quality), the variant/"media" playlist lists segment
// URIs (and is re-polled forever for a live stream), and segments/key files hang
// off both. A relay that only proxied the one URL it was given would work for
// exactly one request and then dead-end the moment the player asks for anything
// the manifest pointed at. So: when the fetched resource IS a manifest, every URI
// line/attribute inside it is rewritten to point back at this same relay route —
// recursively self-similar, so the cascade needs no special-casing per level.
//
// Reuses parseOpenHttpUrl for the SSRF boundary (../openHttp) — the same rules
// ctx.data.http()/ctx.image()/ctx.video() already enforce, not a second copy.

import { OpenHttpError, parseOpenHttpUrl } from './openHttp'

const MANIFEST_TYPES = new Set(['application/vnd.apple.mpegurl', 'application/x-mpegurl', 'audio/mpegurl', 'audio/x-mpegurl'])
// Segment/container/key types an HLS manifest can point at. Kept separate from
// openStream.ts's ALLOWED_VIDEO_TYPES (mp4/webm/ogg only, for the sandboxed
// ctx.video() proxy) — this relay serves a different contract, host-level only.
const SEGMENT_TYPES = new Set([
  'video/mp2t',
  'video/mp4',
  'video/iso.segment',
  'audio/mp4',
  'audio/aac',
  'audio/mpeg',
  'application/octet-stream' // AES-128 key files are commonly served with no specific type
])

export function isHlsManifestResponse(contentType: string, url: URL): boolean {
  const type = contentType.split(';')[0]!.trim().toLowerCase()
  if (MANIFEST_TYPES.has(type)) return true
  // Many origins mis-serve playlists as text/plain or octet-stream — the
  // extension is a reasonable second signal for something we're about to
  // parse as text either way.
  return url.pathname.toLowerCase().endsWith('.m3u8')
}

export function isAllowedSegmentType(contentType: string): boolean {
  return SEGMENT_TYPES.has(contentType.split(';')[0]!.trim().toLowerCase())
}

/** True for the small set of lines inside a manifest that name another resource
 *  URI as a plain line (not a `#EXT-…` tag). Blank lines and tags are left alone
 *  except for the two tags below that carry a URI in an attribute. */
function isUriLine(line: string): boolean {
  const trimmed = line.trim()
  return trimmed.length > 0 && !trimmed.startsWith('#')
}

const ATTR_URI_TAG_RE = /^(#EXT-X-(?:KEY|MAP)):(.*)$/
const URI_ATTR_RE = /URI="([^"]+)"/

/**
 * Rewrite every resource reference inside an HLS manifest (plain URI lines, plus
 * the `URI="…"` attribute on #EXT-X-KEY/#EXT-X-MAP tags) to an absolute URL
 * resolved against the manifest's own URL, then hand it to `relay(absoluteUrl)`
 * to build the URL that actually gets fetched next time.
 *
 * A rewritten line is itself either another manifest (variant/media playlist —
 * fetching it re-enters this same rewrite) or a segment/key — the relay route
 * doesn't need to know which in advance, it re-classifies on each fetch.
 */
export function rewriteHlsManifest(text: string, manifestUrl: URL, relay: (absoluteUrl: string) => string): string {
  const lines = text.split(/\r?\n/)
  const out = lines.map((line) => {
    const attrMatch = ATTR_URI_TAG_RE.exec(line)
    if (attrMatch) {
      const uriMatch = URI_ATTR_RE.exec(attrMatch[2]!)
      if (!uriMatch) return line
      const absolute = new URL(uriMatch[1]!, manifestUrl).toString()
      return line.replace(URI_ATTR_RE, `URI="${relay(absolute)}"`)
    }
    if (isUriLine(line)) {
      const absolute = new URL(line.trim(), manifestUrl).toString()
      return relay(absolute)
    }
    return line
  })
  return out.join('\n')
}

export interface HlsRelayResult {
  /** 'manifest' -> rewritten text, ready to return as-is. 'segment' -> stream the body through. */
  kind: 'manifest' | 'segment'
  contentType: string
  text?: string
  body?: ReadableStream<Uint8Array>
  contentLength: string | null
  contentRange: string | null
  status: number
}

const TIMEOUT_MS = 15_000
/** A manifest is plain text and small (a live playlist is a few KB at most) — cap
 *  generously so a misbehaving origin can't hand back gigabytes of "manifest". */
const MAX_MANIFEST_BYTES = 1024 * 1024
/** One HLS segment is a few seconds of video — a generous per-request cap, same
 *  reasoning as openStream.ts's MAX_STREAM_BYTES. */
const MAX_SEGMENT_BYTES = 32 * 1024 * 1024
/** `application/octet-stream` exists in SEGMENT_TYPES only to admit real AES-128
 *  key files (exactly 16 bytes per the HLS spec) — and it's also what an upstream
 *  with no Content-Type header defaults to below, so this is the widest-open type
 *  this relay accepts. At MAX_SEGMENT_BYTES it doubles as an anonymous,
 *  CORS-open, cache-friendly file relay for ANY large binary an attacker points
 *  it at, unrelated to HLS entirely. A real key file is nowhere near this size,
 *  so cap it far tighter — generous enough for an odd/padded key file, nowhere
 *  near enough to be useful as a general-purpose relay. */
const MAX_OCTET_STREAM_BYTES = 64 * 1024

/** Wrap the upstream body so it errors out the moment more than `max` bytes have
 *  passed through — Content-Length is a hint (and absent on chunked responses), so
 *  this is what actually bounds a streamed transfer. Same shape as
 *  openStream.ts's capStream; kept local since this module's segment contract
 *  (content types, size ceiling) is its own. */
function capStream(body: ReadableStream<Uint8Array>, max: number): ReadableStream<Uint8Array> {
  const reader = body.getReader()
  let seen = 0
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await reader.read()
      if (done) {
        controller.close()
        return
      }
      seen += value.byteLength
      if (seen > max) {
        controller.error(new OpenHttpError('That segment is too large for a widget to load', 413))
        reader.cancel().catch(() => {})
        return
      }
      controller.enqueue(value)
    },
    cancel(reason) {
      reader.cancel(reason).catch(() => {})
    }
  })
}

function requestHeaders(range: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    accept: '*/*',
    'user-agent': 'nexow-widget-proxy/1.0 (+https://nexow.ai)'
  }
  if (range) headers.range = range
  return headers
}

/** Fetch one HLS resource (manifest, nested playlist, segment, or key) on a
 *  widget's behalf. Throws OpenHttpError for every refusal case, same convention
 *  as openStreamFetch/openHttpFetch. */
export async function fetchHlsResource(rawUrl: string, range: string | null, relay: (absoluteUrl: string) => string): Promise<HlsRelayResult> {
  const url = parseOpenHttpUrl(rawUrl)
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), TIMEOUT_MS)
  try {
    let res = await fetch(url, { method: 'GET', headers: requestHeaders(range), signal: ac.signal, redirect: 'manual' })
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location')
      if (!location) throw new OpenHttpError('The upstream redirected without a destination', 502)
      const next = parseOpenHttpUrl(new URL(location, url).toString())
      res = await fetch(next, { method: 'GET', headers: requestHeaders(range), signal: ac.signal, redirect: 'error' })
    }
    if (!res.ok && res.status !== 206) {
      throw new OpenHttpError(`The upstream returned ${res.status}`, 502)
    }
    const contentType = (res.headers.get('content-type') || '').trim() || 'application/octet-stream'
    if (isHlsManifestResponse(contentType, url)) {
      const declared = Number(res.headers.get('content-length') ?? '0')
      if (declared > MAX_MANIFEST_BYTES) throw new OpenHttpError('That playlist is too large for a widget to load', 413)
      const raw = await res.text()
      if (raw.length > MAX_MANIFEST_BYTES) throw new OpenHttpError('That playlist is too large for a widget to load', 413)
      return {
        kind: 'manifest',
        contentType: 'application/vnd.apple.mpegurl',
        text: rewriteHlsManifest(raw, url, relay),
        contentLength: null,
        contentRange: null,
        status: 200
      }
    }
    if (!isAllowedSegmentType(contentType)) {
      throw new OpenHttpError('That URL did not return a supported HLS resource type', 415)
    }
    if (!res.body) throw new OpenHttpError('The upstream returned no body', 502)
    const normalizedType = contentType.split(';')[0]!.trim()
    const maxBytes = normalizedType === 'application/octet-stream' ? MAX_OCTET_STREAM_BYTES : MAX_SEGMENT_BYTES
    return {
      kind: 'segment',
      contentType: normalizedType,
      body: capStream(res.body, maxBytes),
      contentLength: res.headers.get('content-length'),
      contentRange: res.headers.get('content-range'),
      status: res.status
    }
  } catch (err) {
    if (err instanceof OpenHttpError) throw err
    if (ac.signal.aborted) throw new OpenHttpError('The upstream did not respond in time', 504)
    throw new OpenHttpError(err instanceof Error ? err.message : 'The request failed', 502)
  } finally {
    clearTimeout(timer)
  }
}
