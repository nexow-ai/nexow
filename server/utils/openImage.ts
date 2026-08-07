// The binary counterpart to ./openHttp: fetches an external IMAGE on a widget's
// behalf and hands back raw bytes + content-type, instead of parsed JSON/text.
//
// Widgets have no image-loading path of their own — the sandbox CSP's `img-src`
// only allows the module CDNs and the app's own storage origin (see
// app/widgets/sandbox.ts), so `<img src="https://some-photo-host/x.jpg">` is
// silently blocked, and `fetch()` to load it as a blob is blocked outright by
// `connect-src 'none'`. ctx.image(url) routes through this proxy instead, whose
// resulting URL IS on an allowed img-src origin.
//
// Reuses parseOpenHttpUrl for the SSRF boundary (https-only, no private/loopback/
// metadata hosts, no embedded credentials) — the same rules ctx.data.http() already
// enforces, not a second copy of them.

import { OpenHttpError, parseOpenHttpUrl } from './openHttp'

/** Absolute cap on an image body we will buffer and hand back. Larger than
 *  openHttp's JSON cap — real photos routinely exceed 512KB. */
const MAX_IMAGE_BYTES = 8 * 1024 * 1024
const TIMEOUT_MS = 10_000

const REQUEST_HEADERS = {
  accept: 'image/*',
  'user-agent': 'nexow-widget-proxy/1.0 (+https://nexow.ai)'
}

export interface OpenImageResponse {
  contentType: string
  body: ArrayBuffer
}

async function fetchOnce(url: URL, signal: AbortSignal): Promise<Response> {
  return await fetch(url, { method: 'GET', headers: REQUEST_HEADERS, signal, redirect: 'manual' })
}

async function readImageBody(res: Response): Promise<OpenImageResponse> {
  if (!res.ok) {
    throw new OpenHttpError(`The upstream returned ${res.status}`, 502)
  }
  const contentType = (res.headers.get('content-type') || '').split(';')[0]!.trim().toLowerCase()
  // The one hard rule this proxy exists to enforce: it must never become a
  // same-origin relay for arbitrary HTML/JS. Anything that isn't an image is
  // refused outright, regardless of what the URL or file extension implied.
  if (!contentType.startsWith('image/')) {
    throw new OpenHttpError('That URL did not return an image', 415)
  }
  const declared = Number(res.headers.get('content-length') ?? '0')
  if (declared > MAX_IMAGE_BYTES) {
    throw new OpenHttpError('That image is too large for a widget to load', 413)
  }
  const body = await res.arrayBuffer()
  // Content-Length is a hint, not a guarantee — check the real size too, so a
  // chunked response cannot blow past the cap. Truncating binary image data would
  // just produce a corrupt image, so oversize is a hard reject, not a slice.
  if (body.byteLength > MAX_IMAGE_BYTES) {
    throw new OpenHttpError('That image is too large for a widget to load', 413)
  }
  return { contentType, body }
}

/** Fetch a public image on a widget's behalf. Throws OpenHttpError for every
 *  refusal case (blocked host, non-image response, oversized, timeout) — there is
 *  no "return the failure" mode here the way openHttpFetch has for JSON, since an
 *  `<img>` tag has no way to render a structured error either way. */
export async function openImageFetch(rawUrl: string): Promise<OpenImageResponse> {
  const url = parseOpenHttpUrl(rawUrl)
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), TIMEOUT_MS)
  try {
    const res = await fetchOnce(url, ac.signal)
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location')
      if (!location) throw new OpenHttpError('The upstream redirected without a destination', 502)
      // Re-validate the destination under the same rules, then follow exactly once.
      const next = parseOpenHttpUrl(new URL(location, url).toString())
      const hop = await fetch(next, { method: 'GET', headers: REQUEST_HEADERS, signal: ac.signal, redirect: 'error' })
      return await readImageBody(hop)
    }
    return await readImageBody(res)
  } catch (err) {
    if (err instanceof OpenHttpError) throw err
    if (ac.signal.aborted) throw new OpenHttpError('The upstream image did not load in time', 504)
    throw new OpenHttpError(err instanceof Error ? err.message : 'The request failed', 502)
  } finally {
    clearTimeout(timer)
  }
}
