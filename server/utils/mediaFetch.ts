// Download a public image / video / PDF on Copilot's behalf so the browser can store it as
// a widget file (~/widgets/assetStore putAsset). The browser can't fetch it itself (CORS),
// and the widget-files bucket has no server writer — so this returns BYTES, and the tab
// does the upload under the user's own session.
//
// Same SSRF boundary as every other server-side fetch (openHttp.parseOpenHttpUrl: https
// only, no private/loopback/metadata host, no credentials, every redirect hop re-checked),
// plus what bytes-for-storage need:
//   - a hard byte cap enforced WHILE streaming (a declared Content-Length is a hint);
//   - the format decided by the bytes' magic numbers, never by Content-Type or the URL;
//   - only formats a widget can hold, and NO SVG (a document that can carry script).
//
// Known limit, shared with openHttp: hostnames are checked, not resolved. A public name
// that resolves to a private address is not caught here; the Workers runtime cannot reach
// private ranges, and local dev is the only place that matters.

import { ASSET_TYPES } from '~/widgets/assets'
import { OpenHttpError, fetchFollowingRedirects, parseOpenHttpUrl } from './openHttp'

/** Server-side ceiling. Lower than the bucket's 50 MB: a Worker buffers the body once. */
export const MEDIA_FETCH_MAX_BYTES = 25 * 1024 * 1024
export const MEDIA_FETCH_TIMEOUT_MS = 30_000

export interface FetchedMedia {
  bytes: Uint8Array
  ext: string
  mime: string
  kind: string
  /** A safe file name ("report.pdf"), from the response or the URL. */
  name: string
}

const ascii = (b: Uint8Array, at: number, s: string) => s.length + at <= b.length && [...s].every((c, i) => b[at + i] === c.charCodeAt(0))

/** The stored extension these bytes are, or null when they are not a format a widget
 *  holds (HTML, SVG, scripts, archives…). */
export function sniffMediaExt(b: Uint8Array): string | null {
  if (b.length < 12) return null
  if (b[0] === 0x89 && ascii(b, 1, 'PNG')) return 'png'
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg'
  if (ascii(b, 0, 'GIF8')) return 'gif'
  if (ascii(b, 0, 'RIFF') && ascii(b, 8, 'WEBP')) return 'webp'
  if (ascii(b, 0, 'RIFF') && ascii(b, 8, 'WAVE')) return 'wav'
  if (ascii(b, 0, 'fLaC')) return 'flac'
  if (ascii(b, 0, 'BM') && b.length > 26) return 'bmp'
  if (ascii(b, 0, '%PDF-')) return 'pdf'
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'webm'
  if (ascii(b, 0, 'OggS')) return 'ogv'
  if (ascii(b, 4, 'ftyp')) {
    const brand = String.fromCharCode(b[8]!, b[9]!, b[10]!, b[11]!)
    if (brand === 'avif' || brand === 'avis') return 'avif'
    if (brand === 'qt  ') return 'mov'
    return 'mp4'
  }
  if (ascii(b, 0, 'ID3') || (b[0] === 0xff && (b[1]! & 0xe0) === 0xe0)) return 'mp3'
  // Legacy Office (OLE2) and OOXML (zip) need a look inside to tell doc/xls/docx/xlsx
  // apart; storing one wrongly would open in the wrong editor, so they are refused here —
  // Copilot builds documents and sheets itself (add_content).
  return null
}

/** "report.pdf" from a Content-Disposition or the URL path; never a path, never empty. */
export function mediaFileName(url: URL, disposition: string | null, ext: string): string {
  const fromHeader = disposition ? /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition)?.[1] : undefined
  // The LAST path segment only, whatever separators the sender used, and no leading dots.
  let raw = (fromHeader ?? decodeURIComponentSafe(url.pathname.split('/').filter(Boolean).pop() ?? '')).split(/[\\/]/).pop() ?? ''
  raw = raw.replace(/[:*?"<>|\u0000-\u001f]/g, ' ').replace(/^\.+/, '').replace(/\s+/g, ' ').trim()
  const base = raw.replace(/\.[A-Za-z0-9]{1,5}$/, '').slice(0, 80).trim() || 'download'
  return `${base}.${ext}`
}

function decodeURIComponentSafe(s: string): string {
  try { return decodeURIComponent(s) } catch { return s }
}

/** Read a body into one buffer, refusing as soon as it passes `max` bytes. */
export async function readCapped(res: Response, max: number): Promise<Uint8Array> {
  const declared = Number(res.headers.get('content-length') ?? '0')
  if (declared > max) throw new OpenHttpError(`That file is larger than the ${Math.round(max / 1024 / 1024)} MB limit`, 413)
  if (!res.body) return new Uint8Array(0)
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > max) {
      await reader.cancel().catch(() => {})
      throw new OpenHttpError(`That file is larger than the ${Math.round(max / 1024 / 1024)} MB limit`, 413)
    }
    chunks.push(value)
  }
  const out = new Uint8Array(total)
  let at = 0
  for (const c of chunks) { out.set(c, at); at += c.byteLength }
  return out
}

export async function fetchMedia(rawUrl: string, opts: { maxBytes?: number } = {}): Promise<FetchedMedia> {
  const url = parseOpenHttpUrl(rawUrl)
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), MEDIA_FETCH_TIMEOUT_MS)
  try {
    const res = await fetchFollowingRedirects(url, {
      method: 'GET',
      headers: { accept: 'image/*,video/*,application/pdf;q=0.9,*/*;q=0.1', 'user-agent': 'nexow-widget-proxy/1.0 (+https://nexow.ai)' },
      signal: ac.signal
    })
    if (!res.ok) throw new OpenHttpError(`The site answered ${res.status}`, 502)
    const bytes = await readCapped(res, opts.maxBytes ?? MEDIA_FETCH_MAX_BYTES)
    const ext = sniffMediaExt(bytes)
    const type = ext ? ASSET_TYPES[ext] : undefined
    if (!ext || !type) throw new OpenHttpError('That URL is not an image, video, audio or PDF a widget can hold', 415)
    return { bytes, ext, mime: type.mime, kind: type.kind, name: mediaFileName(url, res.headers.get('content-disposition'), ext) }
  } catch (err) {
    if (err instanceof OpenHttpError) throw err
    if (ac.signal.aborted) throw new OpenHttpError('The download took too long', 504)
    throw new OpenHttpError(err instanceof Error ? err.message : 'The download failed', 502)
  } finally {
    clearTimeout(timer)
  }
}
