// YouTube playability for an embed, moved out of components/widgets/MediaEmbed.vue.

import { computed, ref, type Ref } from 'vue'
import type { EmbeddedMedia } from '~/widgets/embedMedia'
import { youtubeWatchUrl } from '~/widgets/embedMedia'

// A cross-origin iframe tells the host nothing about what it is showing, so a
// dead video used to render as YouTube's own black "Video unavailable" card:
// no explanation, no way out, and identical to a bug in our embed pipeline.
//
// YouTube's IFrame API is a postMessage channel, and it is enough on its own —
// send the player a `listening` handshake and it answers with its events,
// `onError` among them. Loading YouTube's iframe_api script would do the same,
// but this way nothing third-party executes on our origin, and unlike a
// server-side preflight the check runs in the viewer's own browser with their
// own session, where the answer is the one they will actually get.

const YOUTUBE_ORIGIN_RE = /^https:\/\/([\w-]+\.)*youtube(-nocookie)?\.com$/
const YOUTUBE_HANDSHAKE_INTERVAL = 400
const YOUTUBE_HANDSHAKE_TIMEOUT = 10000

export function useYoutubePlayability(media: () => EmbeddedMedia, embedFrameEl: Ref<HTMLIFrameElement | null>, t: (key: string) => string) {
  const youtubeErrorCode = ref<number | null>(null)
  /** Bumped to force a fresh iframe when the viewer retries a refused video. */
  const youtubeAttempt = ref(0)

  const isYoutubeEmbed = computed(() => media().kind === 'iframe' && media().provider === 'youtube')

  /**
   * The src actually given to the iframe. YouTube needs `enablejsapi` plus our
   * `origin` before it will talk back; every other provider gets its URL
   * untouched. `media.url` stays the canonical one — it is what the widgets panel
   * records and what "open original" points at.
   */
  const iframeSrc = computed(() => {
    if (media().kind !== 'iframe') return ''
    if (!isYoutubeEmbed.value || typeof window === 'undefined') return media().url
    const url = new URL(media().url)
    url.searchParams.set('enablejsapi', '1')
    url.searchParams.set('origin', window.location.origin)
    return url.toString()
  })

  const youtubeFallbackUrl = computed(() =>
    isYoutubeEmbed.value ? youtubeWatchUrl(media().url) : null
  )

  /** YouTube's documented onError codes. 101 and 150 are the same refusal and
   *  cover the stale-live-stream case that started all this: a broadcast that has
   *  ended, whose recording the owner never published. */
  const youtubeErrorText = computed(() => {
    switch (youtubeErrorCode.value) {
      case null: return ''
      case 2: return t('widget.web.youtube.badId')
      case 5: return t('widget.web.youtube.playerFailed')
      case 100: return t('widget.web.youtube.gone')
      case 101:
      case 150: return t('widget.web.youtube.notEmbeddable')
      default: return t('widget.web.youtube.unknown')
    }
  })

  let youtubeHandshakeTimer: ReturnType<typeof setInterval> | null = null
  let youtubeHandshakeStopper: ReturnType<typeof setTimeout> | null = null

  function stopYoutubeHandshake(): void {
    if (youtubeHandshakeTimer) clearInterval(youtubeHandshakeTimer)
    if (youtubeHandshakeStopper) clearTimeout(youtubeHandshakeStopper)
    youtubeHandshakeTimer = null
    youtubeHandshakeStopper = null
  }

  function sendYoutubeHandshake(): void {
    const frame = embedFrameEl.value?.contentWindow
    if (!frame) return
    frame.postMessage(
      JSON.stringify({ event: 'listening', id: 1, channel: 'widget' }),
      new URL(media().url).origin
    )
  }

  /** Called on the iframe's load event: the player only answers a handshake once
   *  its document is up, and it may need a few tries before it is listening. */
  function watchYoutubeFrame(): void {
    stopYoutubeHandshake()
    if (!isYoutubeEmbed.value || typeof window === 'undefined') return
    sendYoutubeHandshake()
    youtubeHandshakeTimer = setInterval(sendYoutubeHandshake, YOUTUBE_HANDSHAKE_INTERVAL)
    // The player answers within a second or two when it is going to answer at
    // all; past that it is either happy or mute, and either way there is nothing
    // left to ask.
    youtubeHandshakeStopper = setTimeout(stopYoutubeHandshake, YOUTUBE_HANDSHAKE_TIMEOUT)
  }

  /** A message from the embed iframe: YouTube's player events, from its own origin only. */
  function onYoutubeMessage(event: MessageEvent): void {
    const frame = embedFrameEl.value
    if (!frame || event.source !== frame.contentWindow) return
    if (!YOUTUBE_ORIGIN_RE.test(event.origin)) return
    let payload: { event?: string, info?: unknown }
    try {
      payload = typeof event.data === 'string' ? JSON.parse(event.data) : event.data
    } catch {
      return
    }
    if (payload?.event === 'onReady') stopYoutubeHandshake()
    // onError arrives just after onReady — the player initialises and only then
    // reports that it has nothing to play.
    if (payload?.event === 'onError') youtubeErrorCode.value = Number(payload.info)
  }

  function retryYoutube(): void {
    youtubeErrorCode.value = null
    youtubeAttempt.value++
  }

  return {
    youtubeErrorCode, youtubeAttempt, isYoutubeEmbed, iframeSrc, youtubeFallbackUrl, youtubeErrorText,
    stopYoutubeHandshake, watchYoutubeFrame, onYoutubeMessage, retryYoutube
  }
}
