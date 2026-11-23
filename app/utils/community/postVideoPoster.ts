// A post video's poster: the still a feed shows before (and while) the video loads.
//
// `profile_post_media.poster_url` (migration 20261122120000) holds a small JPEG of the
// video's first frame, stored next to the video in the `profile-posts` bucket. The
// uploader makes it at publish time; older videos are repaired by their author's own
// client (usePostVideoPosters) or in bulk by scripts/backfill-video-posters.ts.
//
// Until the column exists on a database, rows simply do not carry the key: every
// reader here treats a missing poster as "none yet" and falls back to the first-frame
// URL fragment (`#t=0.1`) the feed used before.

/** The longest edge of a poster, in pixels: crisp full-screen on a phone, ~40–90 KB. */
export const POSTER_MAX_EDGE = 720
const POSTER_QUALITY = 0.72

interface PosterCarrier {
  media_type?: string | null
  poster_url?: string | null
}

/** The stored poster of a video media row, or undefined (none yet, or not a video). */
export function mediaPosterUrl(media: PosterCarrier | null | undefined): string | undefined {
  if (!media || media.media_type !== 'video') return undefined
  const url = typeof media.poster_url === 'string' ? media.poster_url.trim() : ''
  return url.startsWith('https://') || url.startsWith('http://') ? url : undefined
}

/**
 * The row can take a poster but has none: the column exists (the key is present and
 * null). A database that predates the column sends no key at all, and then there is
 * nowhere to write one — so a repair is not attempted.
 */
export function needsPoster(media: PosterCarrier & { id?: string } | null | undefined): boolean {
  if (!media || media.media_type !== 'video') return false
  return Object.prototype.hasOwnProperty.call(media, 'poster_url') && !mediaPosterUrl(media)
}

/** `<uid>/<post>/0-123.mp4` → `<uid>/<post>/0-123-poster.jpg`: same owner folder, so
 *  the bucket's owner-folder policies cover it and deleting the post's folder takes it. */
export function posterStoragePath(videoPath: string): string {
  const slash = videoPath.lastIndexOf('/')
  const dot = videoPath.lastIndexOf('.')
  const stem = dot > slash ? videoPath.slice(0, dot) : videoPath
  return `${stem}-poster.jpg`
}

/** The video's `src` for an element with no poster: the fragment asks the browser to
 *  seek to (and paint) a real first frame instead of a black box. */
export function firstFrameSrc(url: string): string {
  return url.includes('#') ? url : `${url}#t=0.1`
}

/**
 * Grab the first frame of a video (a picked File, or a CORS-readable URL) as a JPEG.
 * Resolves null on anything it cannot decode — an unsupported codec, a tainted canvas,
 * a timeout — because a missing poster only costs the fallback, never the upload.
 */
export function captureVideoStill(
  source: Blob | string,
  opts: { maxEdge?: number, timeoutMs?: number, signal?: AbortSignal } = {}
): Promise<Blob | null> {
  if (typeof document === 'undefined') return Promise.resolve(null)
  const maxEdge = opts.maxEdge ?? POSTER_MAX_EDGE
  return new Promise((resolve) => {
    const video = document.createElement('video')
    const objectUrl = typeof source === 'string' ? null : URL.createObjectURL(source)
    let settled = false
    const finish = (result: Blob | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      opts.signal?.removeEventListener('abort', abort)
      video.onloadeddata = null
      video.onseeked = null
      video.onerror = null
      video.removeAttribute('src')
      video.load()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
      resolve(result)
    }
    const abort = () => finish(null)
    const timer = setTimeout(abort, opts.timeoutMs ?? 10_000)
    opts.signal?.addEventListener('abort', abort, { once: true })

    video.muted = true
    video.playsInline = true
    video.preload = 'auto'
    if (typeof source === 'string') video.crossOrigin = 'anonymous'
    video.onerror = abort
    // Seek a hair past zero: many encoders leave frame 0 black (a fade-in, a
    // keyframe-less start), and the feed's fallback fragment does the same.
    video.onloadeddata = () => {
      const target = Number.isFinite(video.duration) && video.duration > 0 ? Math.min(0.1, video.duration / 2) : 0.1
      video.currentTime = target
    }
    video.onseeked = () => {
      try {
        const w = video.videoWidth
        const h = video.videoHeight
        if (!w || !h) return finish(null)
        const scale = Math.min(1, maxEdge / Math.max(w, h))
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.round(w * scale))
        canvas.height = Math.max(1, Math.round(h * scale))
        const context = canvas.getContext('2d')
        if (!context) return finish(null)
        context.drawImage(video, 0, 0, canvas.width, canvas.height)
        canvas.toBlob((blob) => finish(blob && blob.size > 0 ? blob : null), 'image/jpeg', POSTER_QUALITY)
      } catch {
        finish(null)
      }
    }
    video.src = objectUrl ?? (source as string)
  })
}
