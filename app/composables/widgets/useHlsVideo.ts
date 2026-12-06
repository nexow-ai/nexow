// A direct video in an embed: plain MP4/WebM/Ogg play off the template's <source>, HLS
// streams need hls.js everywhere but Safari, with one retry through the server relay.
// Moved out of components/widgets/MediaEmbed.vue.

import { computed, ref } from 'vue'
import type { EmbeddedMedia } from '~/widgets/embedMedia'

const HLS_CONTENT_TYPE = 'application/vnd.apple.mpegurl'

/** Route an HLS URL through the server relay (see server/utils/hlsRelay.ts) —
 *  the "ask our server for help" fallback for a stream whose CORS policy blocks
 *  the browser from reaching it directly. */
function relayVideoUrl(url: string): string {
  return `/api/connections/video-relay?u=${encodeURIComponent(url)}`
}

export function useHlsVideo(media: () => EmbeddedMedia, t: (key: string) => string) {
  const directVideoEl = ref<HTMLVideoElement | null>(null)
  const videoError = ref('')
  const videoLoading = ref(false)
  /** Set once a load has fallen back to the server relay — so a second fatal error
   *  is reported as a real failure instead of retried forever. */
  const videoUsingRelay = ref(false)
  // Type-only import: hls.js itself is loaded dynamically (see setupDirectVideo), so
  // it never lands in the initial bundle for widgets that don't embed HLS video.
  type HlsInstance = import('hls.js').default
  let hlsPlayer: HlsInstance | null = null

  const isDirectHls = computed(() => {
    const m = media()
    return m.kind === 'video' && m.contentType === HLS_CONTENT_TYPE
  })

  function teardownDirectVideo(): void {
    hlsPlayer?.destroy()
    hlsPlayer = null
    if (directVideoEl.value) {
      directVideoEl.value.removeAttribute('src')
      directVideoEl.value.load()
    }
  }

  /**
   * Mount an HLS (.m3u8) stream into `directVideoEl`. Safari plays HLS natively off
   * a plain `src`; every other engine has no native HLS support at all, so this is
   * what actually makes a live camera/TV stream play there instead of silently
   * spinning forever (see the codegen VIDEO/EMBEDDED MEDIA prompt sections — this
   * is the host-level ctx.embed.media() path, unrestricted by the widget sandbox's
   * CSP, which is why the fix belongs here and not inside the sandbox).
   *
   * `viaRelay` is the "ask our server for help" fallback: a fatal hls.js load error
   * (most commonly the upstream's CORS policy not allowing this origin) retries
   * ONCE through the server relay, which fetches server-to-server and rewrites the
   * manifest so CORS no longer applies. A second fatal error is reported for real.
   */
  async function setupDirectVideo(viaRelay = false): Promise<void> {
    const current = media()
    if (current.kind !== 'video') return
    teardownDirectVideo()
    videoError.value = ''
    videoUsingRelay.value = viaRelay
    const el = directVideoEl.value
    if (!el) return
    if (current.contentType !== HLS_CONTENT_TYPE) {
      // Plain MP4/WebM/Ogg — the <source> element in the template handles this
      // natively, no JS needed.
      return
    }
    const sourceUrl = viaRelay ? relayVideoUrl(current.url) : current.url
    if (el.canPlayType(HLS_CONTENT_TYPE)) {
      // Safari (and any engine with genuine native HLS support) — a plain src does
      // everything hls.js would, without the extra ~150KB dependency.
      el.src = sourceUrl
      return
    }
    videoLoading.value = true
    try {
      const { default: Hls } = await import('hls.js')
      if (!Hls.isSupported()) {
        videoError.value = t('widget.video.unsupported')
        return
      }
      // Re-check: the embed may have moved on (media changed, component unmounted)
      // while the dynamic import was in flight.
      if (media() !== current || directVideoEl.value !== el) return
      const hls = new Hls()
      hlsPlayer = hls
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (!data.fatal) return
        if (!viaRelay) {
          // First failure — most often CORS. Ask the server for help once before
          // giving up.
          void setupDirectVideo(true)
          return
        }
        videoError.value = t('widget.video.failed')
        hls.destroy()
        hlsPlayer = null
      })
      hls.loadSource(sourceUrl)
      hls.attachMedia(el)
    } catch (err) {
      videoError.value = (err instanceof Error ? err.message : String(err)) || t('widget.video.failed')
    } finally {
      videoLoading.value = false
    }
  }

  function retryDirectVideo(): void {
    void setupDirectVideo(false)
  }

  return { directVideoEl, videoError, videoLoading, videoUsingRelay, isDirectHls, setupDirectVideo, teardownDirectVideo, retryDirectVideo }
}
