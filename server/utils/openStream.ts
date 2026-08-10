// The streaming counterpart to ./openImage: proxies an external VIDEO file on a
// widget's behalf, forwarding Range requests so <video> scrubbing works. Unlike
// openImage (buffers the whole body — fine for a photo), a multi-minute video must
// be piped through, never fully read into memory.
//
// Reuses parseOpenHttpUrl for the SSRF boundary — the same rules ctx.data.http() and
// ctx.image() already enforce, not a second copy of them.

import { OpenHttpError, fetchFollowingRedirects, parseOpenHttpUrl } from './openHttp'

/** Cap per request (a single Range window, or the whole file for an unranged GET).
 *  Range requests mean a widget CAN still read an arbitrarily large file — just not
 *  more than this many bytes per request. */
const MAX_STREAM_BYTES = 64 * 1024 * 1024
/** Connect/headers timeout only — once the upstream starts responding, the transfer
 *  is bounded by capStream's byte ceiling (and the client abandoning a stalled
 *  video), not a fixed wall-clock deadline that would kill a slow-but-live scrub. */
const TIMEOUT_MS = 15_000

const ALLOWED_VIDEO_TYPES = new Set(['video/mp4', 'video/webm', 'video/ogg'])

/** AUDIO the same element family can play. Absent until 2026-08-09, which made a
 *  whole class of widget quietly impossible — a podcast player, a birdsong clip on a
 *  map pin, a radio stream, a sound on an alert — every one of them 415'd. The gap
 *  was hidden rather than obvious because the sandbox's own CSP-violation hint told
 *  the author to "wrap an external video/audio URL with ctx.video(url)", pointing at
 *  the one path that rejected audio.
 *
 *  Spelled out rather than matched as `audio/*` for the same reason the video list is:
 *  this proxy must never become a same-origin relay for arbitrary files, and a prefix
 *  test would admit whatever a server chooses to label audio/. The aliases are real —
 *  `audio/x-wav`, `audio/wave` and `audio/vnd.wave` are all in live use for the same
 *  .wav file, and picking only the canonical spelling rejects real URLs. */
const ALLOWED_AUDIO_TYPES = new Set([
  'audio/mpeg',
  // .m4a/.aac — note this is the AUDIO sibling of video/mp4, and a container that
  // browsers play in <audio> perfectly well.
  'audio/mp4',
  'audio/aac',
  'audio/ogg',
  'audio/opus',
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'audio/vnd.wave',
  'audio/webm',
  'audio/flac',
  'audio/x-flac'
])

const ALLOWED_STREAM_TYPES = new Set([...ALLOWED_VIDEO_TYPES, ...ALLOWED_AUDIO_TYPES])

export interface OpenStreamResult {
  /** 200 (full body) or 206 (the upstream honored our Range request). */
  status: number
  contentType: string
  contentLength: string | null
  contentRange: string | null
  acceptRanges: string | null
  body: ReadableStream<Uint8Array>
}

function requestHeaders(range: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    // Audio is listed explicitly, and a low-q catch-all follows it: a host that takes
    // Accept seriously would 406 an .mp3 request that only asked for video/*, and the
    // response's own content-type is what this proxy actually enforces anyway.
    accept: 'video/*, audio/*, */*;q=0.1',
    'user-agent': 'nexow-widget-proxy/1.0 (+https://nexow.ai)'
  }
  if (range) headers.range = range
  return headers
}

/** Wrap the upstream body so it errors out the moment more than `max` bytes have
 *  passed through. Content-Length is a hint (and absent on a chunked response), so
 *  this — not the header — is what actually bounds a streamed transfer. */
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
        controller.error(new OpenHttpError('That video is too large for a widget to load', 413))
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

/** Fetch a public video on a widget's behalf, forwarding `range` (the incoming
 *  request's Range header, or null) so <video> scrubbing works end to end. Throws
 *  OpenHttpError for every refusal case (blocked host, unsupported type, timeout) —
 *  same convention as openImageFetch. */
export async function openStreamFetch(rawUrl: string, range: string | null): Promise<OpenStreamResult> {
  const url = parseOpenHttpUrl(rawUrl)
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), TIMEOUT_MS)
  try {
    // Every hop re-validated under the same SSRF rules — a media CDN routinely runs
    // vanity host -> edge -> signed object URL, which is more than one redirect.
    const res = await fetchFollowingRedirects(url, { method: 'GET', headers: requestHeaders(range), signal: ac.signal })
    if (!res.ok && res.status !== 206) {
      throw new OpenHttpError(`The upstream returned ${res.status}`, 502)
    }
    const contentType = (res.headers.get('content-type') || '').split(';')[0]!.trim().toLowerCase()
    // The one hard rule this proxy exists to enforce, same as openImage.ts for
    // images: it must never become a same-origin relay for arbitrary files. Checked
    // on the response, never trusted from the URL or a file extension.
    if (!ALLOWED_STREAM_TYPES.has(contentType)) {
      throw new OpenHttpError('That URL did not return a supported audio or video type', 415)
    }
    if (!res.body) throw new OpenHttpError('The upstream returned no body', 502)
    return {
      status: res.status,
      contentType,
      contentLength: res.headers.get('content-length'),
      contentRange: res.headers.get('content-range'),
      acceptRanges: res.headers.get('accept-ranges'),
      body: capStream(res.body, MAX_STREAM_BYTES)
    }
  } catch (err) {
    if (err instanceof OpenHttpError) throw err
    if (ac.signal.aborted) throw new OpenHttpError('The upstream video did not respond in time', 504)
    throw new OpenHttpError(err instanceof Error ? err.message : 'The request failed', 502)
  } finally {
    clearTimeout(timer)
  }
}
