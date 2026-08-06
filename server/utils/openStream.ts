// The streaming counterpart to ./openImage: proxies an external VIDEO file on a
// widget's behalf, forwarding Range requests so <video> scrubbing works. Unlike
// openImage (buffers the whole body — fine for a photo), a multi-minute video must
// be piped through, never fully read into memory.
//
// Reuses parseOpenHttpUrl for the SSRF boundary — the same rules ctx.data.http() and
// ctx.image() already enforce, not a second copy of them.

import { OpenHttpError, parseOpenHttpUrl } from './openHttp'

/** Cap per request (a single Range window, or the whole file for an unranged GET).
 *  Range requests mean a widget CAN still read an arbitrarily large file — just not
 *  more than this many bytes per request. */
const MAX_STREAM_BYTES = 64 * 1024 * 1024
/** Connect/headers timeout only — once the upstream starts responding, the transfer
 *  is bounded by capStream's byte ceiling (and the client abandoning a stalled
 *  video), not a fixed wall-clock deadline that would kill a slow-but-live scrub. */
const TIMEOUT_MS = 15_000

const ALLOWED_VIDEO_TYPES = new Set(['video/mp4', 'video/webm', 'video/ogg'])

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
    accept: 'video/*',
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
    let res = await fetch(url, { method: 'GET', headers: requestHeaders(range), signal: ac.signal, redirect: 'manual' })
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location')
      if (!location) throw new OpenHttpError('The upstream redirected without a destination', 502)
      // Re-validate the destination under the same rules, then follow exactly once.
      const next = parseOpenHttpUrl(new URL(location, url).toString())
      res = await fetch(next, { method: 'GET', headers: requestHeaders(range), signal: ac.signal, redirect: 'error' })
    }
    if (!res.ok && res.status !== 206) {
      throw new OpenHttpError(`The upstream returned ${res.status}`, 502)
    }
    const contentType = (res.headers.get('content-type') || '').split(';')[0]!.trim().toLowerCase()
    // The one hard rule this proxy exists to enforce, same as openImage.ts for
    // images: it must never become a same-origin relay for arbitrary files. Checked
    // on the response, never trusted from the URL or a file extension.
    if (!ALLOWED_VIDEO_TYPES.has(contentType)) {
      throw new OpenHttpError('That URL did not return a supported video type', 415)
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
