// A still image, never a playing preview. Only one visible tile extracts a
// frame at a time, and the detached decoder/network resource is always freed.
const posters = new Map<string, string | null>()
let queue: Promise<unknown> = Promise.resolve()
export function profileVideoPoster(url: string, scope: string, signal: AbortSignal): Promise<string | null> {
  const key = `${scope}:${url}`
  if (posters.has(key)) return Promise.resolve(posters.get(key) ?? null)
  const task = queue.catch(() => {}).then(async () => {
    if (signal.aborted) return null
    if (posters.has(key)) return posters.get(key) ?? null
    const result = await extract(url, signal)
    if (!signal.aborted) {
      posters.set(key, result)
      while (posters.size > 24) posters.delete(posters.keys().next().value!)
    }
    return result
  })
  queue = task
  return task
}
function extract(url: string, signal: AbortSignal): Promise<string | null> {
  return new Promise(resolve => {
    const video = document.createElement('video')
    let settled = false
    const finish = (result: string | null) => {
      if (settled) return
      settled = true; clearTimeout(timer); signal.removeEventListener('abort', abort)
      video.onloadedmetadata = null; video.onseeked = null; video.onerror = null
      video.pause(); video.removeAttribute('src'); video.load()
      resolve(result)
    }
    const abort = () => finish(null)
    const timer = setTimeout(abort, 8000)
    signal.addEventListener('abort', abort, { once: true })
    video.crossOrigin = 'anonymous'; video.preload = 'metadata'; video.muted = true; video.playsInline = true
    video.onerror = abort
    video.onloadedmetadata = () => { video.currentTime = Math.min(.1, Number.isFinite(video.duration) ? video.duration / 2 : .1) }
    video.onseeked = () => {
      try {
        if (!video.videoWidth || !video.videoHeight) return finish(null)
        const canvas = document.createElement('canvas')
        const scale = 320 / Math.max(video.videoWidth, video.videoHeight)
        canvas.width = Math.max(1, Math.round(video.videoWidth * scale)); canvas.height = Math.max(1, Math.round(video.videoHeight * scale))
        const context = canvas.getContext('2d')
        if (!context) return finish(null)
        context.drawImage(video, 0, 0, canvas.width, canvas.height)
        finish(canvas.toDataURL('image/jpeg', .65))
      } catch { finish(null) } // CORS/unsupported codec: keep the play tile.
    }
    video.src = url
  })
}
