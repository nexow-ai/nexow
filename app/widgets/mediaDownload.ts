// Ask the server to download a public image / video / PDF for us (server/api/embeds/media/
// fetch.post.ts): the browser can't fetch it itself (CORS), and the server does the SSRF,
// size and format checks. Returns the bytes as a Blob with the format the BYTES are and a
// safe file name, ready for assetStore.putAsset.

export interface DownloadedMedia {
  blob: Blob
  name: string
  ext: string
  kind: string
}

export class MediaDownloadError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
    this.name = 'MediaDownloadError'
  }
}

export async function downloadMedia(url: string, opts: { signal?: AbortSignal, fetcher?: typeof fetch } = {}): Promise<DownloadedMedia> {
  const f = opts.fetcher ?? fetch
  const res = await f('/api/embeds/media/fetch', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url }),
    signal: opts.signal
  })
  if (!res.ok) {
    const data = await res.json().catch(() => null) as { statusMessage?: string, message?: string } | null
    throw new MediaDownloadError(data?.statusMessage || data?.message || res.statusText || `HTTP ${res.status}`, res.status)
  }
  const ext = res.headers.get('x-nexow-media-ext') ?? ''
  const kind = res.headers.get('x-nexow-media-kind') ?? ''
  if (!ext || !kind) throw new MediaDownloadError('The download came back without a format.', 502)
  let name = `download.${ext}`
  try { name = decodeURIComponent(res.headers.get('x-nexow-media-name') ?? name) } catch { /* keep the fallback */ }
  return { blob: await res.blob(), name, ext, kind }
}
