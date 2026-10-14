<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { EmbeddedMedia, WebEmbedBlock } from '~/widgets/embedMedia'
import { youtubeWatchUrl } from '~/widgets/embedMedia'

const props = defineProps<{ media: EmbeddedMedia }>()
const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { openAuth } = useAuthModal()
const { ensureLoaded, runtimeConnFor } = useConnections()
const { connectionsOpen, connectionsTab, selectedVenueId } = useConnectionsPanel()
// Which rungs of the ladder this account has bought. Server preview and remote
// browser are Sponsor because they cost money to serve; the plain iframe is not.
const webAccess = useWebEmbedAccess()
// Pulled out because the two paid rungs are referenced in half a dozen places
// between the blocked panel and the toolbar.
const { canServerPreview, canRemoteBrowser } = webAccess
// The Nexow browser extension: when present, OAuth sign-ins inside this frame hop
// to a real browser tab, and the frame reloads once that tab closes.
const nexowExt = useNexowExtension()

type WebEmbedCheckResponse = {
  finalUrl?: string
  embeddable?: boolean
  block?: WebEmbedBlock
}

type WebEmbedServerResponse = {
  html?: string
  finalUrl?: string
  truncated?: boolean
}

type WebEmbedRemoteResponse = {
  viewerUrl?: string
  provider?: string
  expiresAt?: string
  sessionId?: string
}

const rootEl = ref<HTMLElement | null>(null)
const serverLoading = ref(false)
const serverHtml = ref('')
const serverError = ref<string | null>(null)
const remoteLoading = ref(false)
const remoteUrl = ref('')
const remoteSessionId = ref('')
const remoteError = ref<string | null>(null)
const remoteViewportMode = ref<'desktop' | 'fit'>('desktop')
const accessError = ref<string | null>(null)
/** Set when the server answers 503: it has no remote-browser provider configured,
 *  so the only way forward is the user's own Browserbase key. */
const needsOwnKey = ref(false)
const localBlock = ref<WebEmbedBlock | null>(null)
const cameraVideoEl = ref<HTMLVideoElement | null>(null)
const cameraStream = ref<MediaStream | null>(null)
const cameraLoading = ref(false)
const cameraError = ref('')
const cameraFacingMode = ref<'user' | 'environment'>('user')
const embedFrameEl = ref<HTMLIFrameElement | null>(null)
const youtubeErrorCode = ref<number | null>(null)
/** Bumped to force a fresh iframe when the viewer retries a refused video. */
const youtubeAttempt = ref(0)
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
const webZoom = ref(1)
const embedSize = ref({ width: 960, height: 640 })
let checkSeq = 0
let resizeObserver: ResizeObserver | null = null

const WEB_ZOOM_MIN = 0.5
const WEB_ZOOM_MAX = 2
const WEB_ZOOM_STEP = 0.1
const REMOTE_DESKTOP_VIEWPORT = { width: 1280, height: 900 }

const isSignedIn = computed(() => auth.isAuthenticated.value)
// A Browserbase key of the user's own. Optional now: the deployment's key covers
// entitled accounts, and this is a bring-your-own-bill override for anyone who
// would rather spend their own quota. It is only ever OFFERED when the server says
// it has no key of its own.
const browserbaseConnection = computed(() => {
  const conn = runtimeConnFor('browserbase')
  return conn?.apiKey?.trim() ? conn : null
})
const hasBrowserbaseConnection = computed(() => !!browserbaseConnection.value)
/** The badge over the blocked panel, and the tooltip on the two paid buttons. Says
 *  "Unlock with Sponsor" to someone who can't yet, "Included with your Sponsor plan"
 *  to someone who can — a badge that keeps advertising a plan you already bought
 *  reads as a bug. */
const paidHint = computed(() =>
  canRemoteBrowser.value
    ? t('themes.editor.tier.unlockedHint', { tier: webAccess.planName('remoteBrowser') })
    : webAccess.lockedHint('remoteBrowser')
)
const signInRequirement = computed(() => t('widget.web.signInRequired'))
const upgradeRequirement = computed(() => t('widget.web.tierRequired', { tier: webAccess.planName('remoteBrowser') }))
const browserbaseRequirement = computed(() => t('widget.web.needsBrowserbase'))
const cameraRunning = computed(() => !!cameraStream.value)
const cameraSupported = computed(() =>
  typeof navigator !== 'undefined' &&
  !!navigator.mediaDevices &&
  typeof navigator.mediaDevices.getUserMedia === 'function'
)

const blockedWeb = computed(() =>
  props.media.kind === 'iframe' &&
  props.media.provider === 'web' &&
  !!(props.media.blocked || localBlock.value)
)

const blockedStatus = computed(() => {
  if (accessError.value) return accessError.value
  if (remoteError.value) return remoteError.value
  if (serverError.value) return t('widget.web.serverPreviewFailed')
  return ''
})

// The remote-browser button says three different things, and which one is a real
// statement about where the account stands: not entitled → what it costs; entitled
// but the deployment has no key and neither do they → the way to bring one;
// otherwise → just open it.
const remoteActionLabel = computed(() => {
  if (remoteLoading.value) return t('widget.web.opening')
  if (!canRemoteBrowser.value) return t('widget.web.unlockRemoteBrowser')
  if (needsOwnKey.value && !hasBrowserbaseConnection.value) return t('widget.web.addBrowserbaseKey')
  return t('widget.web.remoteBrowser')
})

// Two labels, deliberately: the toolbar button names the tool ("Server service"),
// the blocked panel's button is a sentence about what pressing it does ("Use server
// service"). They are never on screen at once, and the difference is what tells them
// apart in the tests.
const serverActionLabel = computed(() => {
  if (serverLoading.value) return t('widget.web.loading')
  return canServerPreview.value ? t('widget.web.serverService') : t('widget.web.unlockServerService')
})

const serverPanelLabel = computed(() => {
  if (serverLoading.value) return t('widget.web.loading')
  return canServerPreview.value ? t('widget.web.useServerService') : t('widget.web.unlockServerService')
})

// What the blocked panel says under its heading, in the three states a reader can be
// in: signed out (sign in), signed in but not entitled (what it costs), entitled
// (which button to press).
const blockedHint = computed(() => {
  if (!isSignedIn.value) return signInRequirement.value
  return canRemoteBrowser.value ? t('widget.web.blockedPaidHint') : upgradeRequirement.value
})

const remoteActionIcon = computed(() => {
  if (!canRemoteBrowser.value) return 'i-lucide-lock'
  return needsOwnKey.value && !hasBrowserbaseConnection.value ? 'i-lucide-plug' : 'i-lucide-cloud-cog'
})

const webZoomLabel = computed(() => `${Math.round(webZoom.value * 100)}%`)
const webZoomStyle = computed(() => ({
  '--web-embed-zoom': webZoom.value,
  '--web-embed-native-width': `${REMOTE_DESKTOP_VIEWPORT.width}px`,
  '--web-embed-native-height': `${REMOTE_DESKTOP_VIEWPORT.height}px`,
  '--web-embed-layout-width': `${Math.round(REMOTE_DESKTOP_VIEWPORT.width * webZoom.value)}px`,
  '--web-embed-layout-height': `${Math.round(REMOTE_DESKTOP_VIEWPORT.height * webZoom.value)}px`
} as Record<string, number | string>))

/** An HTTP failure from one of the embed routes, with the status kept — the caller
 *  has to tell "you need a plan" (402) apart from "this deployment has no remote
 *  browser" (503) apart from "that URL didn't work" (400). */
class EmbedRouteError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
    this.name = 'EmbedRouteError'
  }
}

async function postJson<T>(url: string, body: Record<string, unknown>, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    ...init
  })
  if (!res.ok) {
    const data = await res.json().catch(() => null) as { statusMessage?: string; message?: string } | null
    throw new EmbedRouteError(
      data?.statusMessage || data?.message || res.statusText || `HTTP ${res.status}`,
      res.status
    )
  }
  return await res.json() as T
}

async function checkWebBlock(): Promise<void> {
  const seq = ++checkSeq
  localBlock.value = null
  if (props.media.kind !== 'iframe' || props.media.provider !== 'web' || props.media.blocked) return
  if (typeof window === 'undefined' || typeof fetch !== 'function') return
  try {
    const check = await postJson<WebEmbedCheckResponse>('/api/embeds/web/check', { url: props.media.url })
    if (seq !== checkSeq) return
    localBlock.value = check.embeddable === false && check.block ? check.block : null
  } catch (err) {
    console.warn('[nexow] web embed component preflight failed', err)
  }
}

function stopCamera(): void {
  const stream = cameraStream.value
  if (stream) {
    for (const track of stream.getTracks()) track.stop()
  }
  cameraStream.value = null
  if (cameraVideoEl.value) cameraVideoEl.value.srcObject = null
}

async function startCamera(mode = cameraFacingMode.value): Promise<void> {
  cameraError.value = ''
  if (!cameraSupported.value) {
    cameraError.value = 'Camera is not available in this browser.'
    return
  }
  cameraLoading.value = true
  try {
    stopCamera()
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: mode } }
    })
    cameraFacingMode.value = mode
    cameraStream.value = stream
    await nextTick()
    if (cameraVideoEl.value) {
      cameraVideoEl.value.srcObject = stream
      await cameraVideoEl.value.play().catch(() => {})
    }
  } catch (err) {
    cameraError.value = err instanceof Error ? err.message : 'Camera permission was denied.'
    stopCamera()
  } finally {
    cameraLoading.value = false
  }
}

async function switchCamera(): Promise<void> {
  await startCamera(cameraFacingMode.value === 'user' ? 'environment' : 'user')
}

const HLS_CONTENT_TYPE = 'application/vnd.apple.mpegurl'
const isDirectHls = computed(() => props.media.kind === 'video' && props.media.contentType === HLS_CONTENT_TYPE)

/** Route an HLS URL through the server relay (see server/utils/hlsRelay.ts) —
 *  the "ask our server for help" fallback for a stream whose CORS policy blocks
 *  the browser from reaching it directly. */
function relayVideoUrl(url: string): string {
  return `/api/connections/video-relay?u=${encodeURIComponent(url)}`
}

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
  const media = props.media
  if (media.kind !== 'video') return
  teardownDirectVideo()
  videoError.value = ''
  videoUsingRelay.value = viaRelay
  const el = directVideoEl.value
  if (!el) return
  if (media.contentType !== HLS_CONTENT_TYPE) {
    // Plain MP4/WebM/Ogg — the <source> element in the template handles this
    // natively, no JS needed.
    return
  }
  const sourceUrl = viaRelay ? relayVideoUrl(media.url) : media.url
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
    if (props.media !== media || directVideoEl.value !== el) return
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
    videoError.value = errorText(err) || t('widget.video.failed')
  } finally {
    videoLoading.value = false
  }
}

function retryDirectVideo(): void {
  void setupDirectVideo(false)
}

// --- YouTube playability ------------------------------------------------------
//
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

const isYoutubeEmbed = computed(() => props.media.kind === 'iframe' && props.media.provider === 'youtube')

/**
 * The src actually given to the iframe. YouTube needs `enablejsapi` plus our
 * `origin` before it will talk back; every other provider gets its URL
 * untouched. `media.url` stays the canonical one — it is what the widgets panel
 * records and what "open original" points at.
 */
const iframeSrc = computed(() => {
  if (props.media.kind !== 'iframe') return ''
  if (!isYoutubeEmbed.value || typeof window === 'undefined') return props.media.url
  const url = new URL(props.media.url)
  url.searchParams.set('enablejsapi', '1')
  url.searchParams.set('origin', window.location.origin)
  return url.toString()
})

const youtubeFallbackUrl = computed(() =>
  isYoutubeEmbed.value ? youtubeWatchUrl(props.media.url) : null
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
    new URL(props.media.url).origin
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

function onFrameMessage(event: MessageEvent): void {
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

function clampDimension(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, Math.round(value)))
}

function updateEmbedSize(): void {
  const rect = rootEl.value?.getBoundingClientRect()
  if (!rect || rect.width < 1 || rect.height < 1) return
  embedSize.value = {
    width: clampDimension(rect.width, 480, 1600),
    height: clampDimension(rect.height, 320, 1200)
  }
}

function remoteBrowserViewport(): { width: number; height: number } {
  updateEmbedSize()
  if (remoteViewportMode.value === 'desktop') return REMOTE_DESKTOP_VIEWPORT
  return {
    width: clampDimension(embedSize.value.width, 480, 1600),
    height: clampDimension(embedSize.value.height, 320, 1200)
  }
}

/**
 * The two gates in front of a paid rung, in the only order that reads right:
 * sign in first (there is no plan without an account), then the plan.
 *
 * Both refusals lead somewhere — the auth modal, or the plans page — because a
 * locked control that just says no is a dead end, and this one is a dead end in the
 * middle of a page the user was trying to read.
 */
function requireAdvancedAccess(feature: 'serverPreview' | 'remoteBrowser'): boolean {
  if (!isSignedIn.value) {
    accessError.value = signInRequirement.value
    openAuth('email')
    return false
  }
  if (!webAccess.allows(feature)) {
    accessError.value = upgradeRequirement.value
    webAccess.promptUpgrade()
    return false
  }
  accessError.value = null
  return true
}

function openAdvancedAuth(): void {
  accessError.value = signInRequirement.value
  openAuth('email')
}

function openBrowserbaseConnector(): void {
  connectionsOpen.value = true
  connectionsTab.value = 'services'
  selectedVenueId.value = 'browserbase'
}

/**
 * A 402 here means the client's idea of the plan is staler than the server's — a
 * lapse that hasn't reached /api/billing/balance yet. It is not a failure of the
 * tool, so it is recorded as an ACCESS problem: the panel then says what the rung
 * costs instead of "the server couldn't load this site", and doesn't offer the next
 * rung down as if this one had been tried and failed.
 */
function isPlanRefusal(err: unknown): boolean {
  return err instanceof EmbedRouteError && err.status === 402
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

async function useServerService(): Promise<void> {
  if (props.media.kind !== 'iframe' || props.media.provider !== 'web') return
  if (!requireAdvancedAccess('serverPreview')) return
  serverLoading.value = true
  serverError.value = null
  remoteError.value = null
  try {
    if (typeof window === 'undefined' || typeof fetch !== 'function') throw new Error('Server service is unavailable')
    const res = await postJson<WebEmbedServerResponse>('/api/embeds/web/server', { url: props.media.url })
    if (!res.html) throw new Error('Server service returned an empty preview')
    serverHtml.value = res.html
  } catch (err) {
    if (isPlanRefusal(err)) accessError.value = upgradeRequirement.value
    else serverError.value = errorText(err)
  } finally {
    serverLoading.value = false
  }
}

async function useRemoteBrowser(): Promise<void> {
  if (props.media.kind !== 'iframe' || props.media.provider !== 'web') return
  if (!requireAdvancedAccess('remoteBrowser')) return
  await ensureLoaded()
  // A key of the user's own is an override, not a precondition: the deployment's
  // key is what an entitled account is paying for. Only when the server says it has
  // none (503) does bringing your own become the way forward.
  const browserbase = browserbaseConnection.value
  if (needsOwnKey.value && !browserbase) {
    remoteError.value = browserbaseRequirement.value
    openBrowserbaseConnector()
    return
  }
  // One widget, one browser: re-pointing or reloading must hand the old one back
  // rather than stack a second metered session behind the first. The old viewer
  // goes with it — a released session paints a disconnect notice, and a stale
  // "disconnected" frame is a worse thing to look at than the loading state.
  remoteUrl.value = ''
  await releaseRemote()
  remoteLoading.value = true
  remoteError.value = null
  try {
    if (typeof window === 'undefined' || typeof fetch !== 'function') throw new Error('Remote browser is unavailable')
    const res = await postJson<WebEmbedRemoteResponse>('/api/embeds/web/remote-browser', {
      url: props.media.url,
      viewport: remoteBrowserViewport(),
      ...(browserbase
        ? { browserbase: { apiKey: browserbase.apiKey, projectId: browserbase.meta?.projectId } }
        : {})
    })
    if (!res.viewerUrl) throw new Error('Remote browser returned an empty viewer URL')
    needsOwnKey.value = false
    remoteUrl.value = res.viewerUrl
    remoteSessionId.value = res.sessionId ?? ''
    webZoom.value = 1
    serverHtml.value = ''
  } catch (err) {
    if (err instanceof EmbedRouteError && err.status === 503) {
      // No provider on this deployment. Their own key is the only route left.
      needsOwnKey.value = true
      remoteError.value = browserbaseRequirement.value
      if (!browserbase) openBrowserbaseConnector()
    } else if (isPlanRefusal(err)) {
      accessError.value = upgradeRequirement.value
    } else {
      remoteError.value = errorText(err)
    }
  } finally {
    remoteLoading.value = false
  }
}

/**
 * Hand the remote browser back.
 *
 * A session is billed by the hour and the provider plan caps how many run at once,
 * so a widget that opened one and then closed — or moved to another URL — must not
 * leave a real Chrome idling until its own timeout fires. `keepalive` so the call
 * survives the tab being closed, and every failure is swallowed: this runs during
 * teardown, where there is nothing the user could do about it and the session
 * timeout is the backstop.
 */
async function releaseRemote(): Promise<void> {
  const sessionId = remoteSessionId.value
  remoteSessionId.value = ''
  if (!sessionId) return
  if (typeof window === 'undefined' || typeof fetch !== 'function') return
  const browserbase = browserbaseConnection.value
  try {
    await postJson<{ released: boolean }>(
      '/api/embeds/web/release',
      {
        sessionId,
        ...(browserbase
          ? { browserbase: { apiKey: browserbase.apiKey, projectId: browserbase.meta?.projectId } }
          : {})
      },
      { keepalive: true }
    )
  } catch {
    // Best effort by design — see the note above.
  }
}

function clampWebZoom(value: number): number {
  return Math.min(WEB_ZOOM_MAX, Math.max(WEB_ZOOM_MIN, Number(value.toFixed(2))))
}

function changeWebZoom(delta: number): void {
  webZoom.value = clampWebZoom(webZoom.value + delta)
}

function resetWebZoom(): void {
  webZoom.value = 1
}

async function toggleRemoteViewportMode(): Promise<void> {
  remoteViewportMode.value = remoteViewportMode.value === 'desktop' ? 'fit' : 'desktop'
  if (remoteUrl.value) await useRemoteBrowser()
}

// Declared before the immediate watch below, which reads it synchronously
// during setup (immediate:true fires the callback as part of the watch() call
// itself, before this script has reached the `let isMounted` line further
// down) — a `let` after that point would still be in its temporal dead zone.
let isMounted = false

watch(
  () => props.media,
  () => {
    checkSeq++
    serverLoading.value = false
    serverHtml.value = ''
    serverError.value = null
    remoteLoading.value = false
    // Pointed somewhere else: hand the old browser back, don't just forget it.
    remoteUrl.value = ''
    void releaseRemote()
    remoteError.value = null
    remoteViewportMode.value = 'desktop'
    accessError.value = null
    needsOwnKey.value = false
    webZoom.value = 1
    youtubeErrorCode.value = null
    stopYoutubeHandshake()
    cameraError.value = ''
    cameraLoading.value = false
    if (props.media.kind === 'camera') {
      cameraFacingMode.value = props.media.facingMode ?? 'user'
    } else {
      stopCamera()
    }
    videoError.value = ''
    videoLoading.value = false
    if (props.media.kind === 'video') {
      // The <video ref> only exists after the DOM updates for the new v-if
      // branch. On the very FIRST run (this watcher is `immediate`, so it fires
      // during setup — before the component has mounted at all) a bare
      // nextTick() is not a reliable enough guarantee that the ref has attached
      // in every host environment; onMounted below covers that case instead,
      // since Vue guarantees it fires after the initial DOM commit. This branch
      // only needs to act for a LATER media change, once already mounted.
      if (isMounted) void nextTick().then(() => setupDirectVideo(false))
    } else {
      teardownDirectVideo()
    }
    void checkWebBlock()
  },
  { immediate: true }
)

/** The URL whose refusal already triggered an automatic server preview. Keyed by
 *  URL so re-pointing the widget re-arms it, while a failure is never retried in a
 *  loop — after one attempt the next rung (or the panel) takes over. */
let autoServedUrl = ''
/** Same once-per-URL latch for the remote-browser climb after the server rung
 *  fails. A second automatic session on a URL that already refused would burn a
 *  metered browser in a loop. */
let autoRemoteUrl = ''

/**
 * A page that refuses to be framed is the whole reason the paid rungs exist, so
 * an account that already owns them gets the page instead of a panel with one
 * button on it.
 *
 * Server first — that rung is cheap and is enough for many blocked pages. If it
 * fails, an entitled account climbs to the remote browser the same way, without
 * waiting for a press: the panel that would otherwise appear has only one useful
 * action left. An account WITHOUT the rung keeps the panel — the upgrade path is
 * the useful thing to show there, not an automatic 402.
 *
 * Registered AFTER the media watcher above, which resets serverHtml/serverLoading
 * on every media change: reversed, this one's immediate run would kick off a fetch
 * that the reset then contradicts. It watches the entitlement as well as the block
 * because the plan resolves asynchronously — a widget usually learns the site is
 * blocked before it learns what the account may do about it.
 */
watch(
  [blockedWeb, canServerPreview],
  ([blocked, entitled]) => {
    if (!blocked || !entitled || !isSignedIn.value) return
    if (props.media.kind !== 'iframe' || props.media.provider !== 'web') return
    if (serverHtml.value || remoteUrl.value || serverLoading.value) return
    if (autoServedUrl === props.media.url) return
    autoServedUrl = props.media.url
    void useServerService()
  },
  { immediate: true }
)

watch(
  [blockedWeb, canRemoteBrowser, serverError],
  ([blocked, entitled, failed]) => {
    if (!blocked || !entitled || !failed || !isSignedIn.value) return
    if (props.media.kind !== 'iframe' || props.media.provider !== 'web') return
    if (remoteUrl.value || remoteLoading.value || serverHtml.value) return
    if (autoRemoteUrl === props.media.url) return
    autoRemoteUrl = props.media.url
    void useRemoteBrowser()
  },
  { immediate: true }
)

watch([nexowExt.present, () => props.media.url], () => {
  if (props.media.kind !== 'iframe' || props.media.provider !== 'web') return
  try { nexowExt.registerEmbed(new URL(props.media.url).hostname) } catch { /* not a URL */ }
}, { immediate: true })

watch(nexowExt.oauthDoneTick, () => {
  if (props.media.kind === 'iframe' && props.media.provider === 'web') youtubeAttempt.value++
})

onMounted(() => {
  void ensureLoaded()
  updateEmbedSize()
  if (typeof ResizeObserver !== 'undefined' && rootEl.value) {
    resizeObserver = new ResizeObserver(updateEmbedSize)
    resizeObserver.observe(rootEl.value)
  }
  window.addEventListener('message', onFrameMessage)
  isMounted = true
  if (props.media.kind === 'video') void setupDirectVideo(false)
})

onBeforeUnmount(() => {
  window.removeEventListener('message', onFrameMessage)
  stopYoutubeHandshake()
  stopCamera()
  teardownDirectVideo()
  // The widget is going away; the metered browser behind it should too.
  void releaseRemote()
  resizeObserver?.disconnect()
  resizeObserver = null
})
</script>

<template>
  <div ref="rootEl" class="absolute inset-0 bg-black">
    <div
      v-if="media.kind === 'camera'"
      class="relative flex h-full w-full items-center justify-center overflow-hidden bg-black text-white"
    >
      <video
        v-show="cameraRunning"
        ref="cameraVideoEl"
        class="h-full w-full object-cover"
        autoplay
        playsinline
        muted
      />
      <div v-if="!cameraRunning" class="flex max-w-[20rem] flex-col items-center gap-3 px-5 text-center">
        <span class="flex size-10 items-center justify-center rounded-lg border border-neutral-400/25 bg-neutral-400/10 text-white">
          <UIcon name="i-lucide-camera" class="size-5" />
        </span>
        <div class="space-y-1">
          <p class="text-sm font-semibold">{{ media.title }}</p>
          <p class="text-xs leading-5 text-white/60">Camera stays local to this browser.</p>
        </div>
        <button
          type="button"
          class="web-embed-action-btn web-embed-toolbar-btn--server"
          :disabled="cameraLoading"
          @click="startCamera()"
        >
          <UIcon name="i-lucide-video" class="size-3.5 shrink-0" />
          <span>{{ cameraLoading ? 'Starting...' : 'Start camera' }}</span>
        </button>
        <p v-if="cameraError" class="text-xs leading-5 text-red-400">{{ cameraError }}</p>
      </div>
      <div v-else class="absolute right-2 top-2 z-10 flex items-center gap-1">
        <button
          type="button"
          class="web-embed-toolbar-btn web-embed-toolbar-btn--neutral"
          :disabled="cameraLoading"
          @click="switchCamera"
        >
          <UIcon name="i-lucide-refresh-cw" class="size-3.5 shrink-0" />
          <span>Switch</span>
        </button>
        <button
          type="button"
          class="web-embed-toolbar-btn web-embed-toolbar-btn--neutral"
          @click="stopCamera"
        >
          <UIcon name="i-lucide-video-off" class="size-3.5 shrink-0" />
          <span>Stop</span>
        </button>
      </div>
    </div>

    <div
      v-else-if="remoteUrl"
      class="web-embed-viewport bg-black"
      :class="{ 'web-embed-viewport--desktop': remoteViewportMode === 'desktop' }"
      :style="webZoomStyle"
    >
      <div class="web-embed-native">
        <div class="web-embed-scaled">
          <iframe
            :key="`remote:${remoteUrl}`"
            class="web-embed-frame border-0 bg-black"
            :src="remoteUrl"
            :title="`${media.title} remote browser`"
            allow="clipboard-read; clipboard-write; fullscreen; autoplay"
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-pointer-lock"
            loading="lazy"
            referrerpolicy="no-referrer"
          />
        </div>
      </div>
    </div>

    <div
      v-else-if="blockedWeb && serverHtml"
      class="web-embed-viewport bg-white"
      :style="webZoomStyle"
    >
      <div class="web-embed-scaled">
        <iframe
          :key="`server:${media.url}`"
          class="web-embed-frame border-0 bg-white"
          :srcdoc="serverHtml"
          :title="`${media.title} server preview`"
          sandbox="allow-forms allow-popups"
          loading="lazy"
          referrerpolicy="no-referrer"
        />
      </div>
    </div>

    <div
      v-else-if="blockedWeb"
      class="flex h-full w-full items-center justify-center bg-default px-5 text-center text-default"
    >
      <div class="max-w-[22rem] space-y-3">
        <span class="web-embed-access-badge mx-auto">
          <ThemesTierMark tier="sponsor" :size="14" :animated="false" />
          <span>{{ paidHint }}</span>
        </span>
        <p class="text-sm font-semibold text-highlighted">
          {{ t('widget.web.blocked') }}
        </p>
        <p class="text-xs leading-5 text-muted">
          {{ blockedHint }}
        </p>
        <div class="flex flex-wrap justify-center gap-1.5">
          <button
            v-if="!isSignedIn"
            type="button"
            class="web-embed-action-btn web-embed-action-btn--server"
            @click="openAdvancedAuth"
          >
            <UIcon name="i-lucide-log-in" class="size-3.5 shrink-0" />
            <span>{{ t('widget.web.signIn') }}</span>
          </button>
          <button
            v-else-if="!serverError"
            type="button"
            class="web-embed-action-btn web-embed-action-btn--server"
            :disabled="serverLoading"
            @click="useServerService"
          >
            <UIcon
              :name="canServerPreview ? 'i-lucide-server-cog' : 'i-lucide-lock'"
              class="size-3.5 shrink-0"
            />
            <span>{{ serverPanelLabel }}</span>
          </button>
          <button
            v-else
            type="button"
            class="web-embed-action-btn web-embed-action-btn--remote"
            :disabled="remoteLoading"
            @click="useRemoteBrowser"
          >
            <UIcon :name="remoteActionIcon" class="size-3.5 shrink-0" />
            <span>{{ remoteActionLabel }}</span>
          </button>
        </div>
        <p v-if="blockedStatus" class="text-xs leading-5 text-red-500">
          {{ blockedStatus }}
        </p>
      </div>
    </div>

    <div
      v-else-if="isYoutubeEmbed && youtubeErrorCode !== null"
      class="flex h-full w-full items-center justify-center bg-default px-5 text-center text-default"
    >
      <div class="max-w-[22rem] space-y-3">
        <span class="mx-auto flex size-10 items-center justify-center rounded-lg border border-default bg-elevated text-muted">
          <UIcon name="i-lucide-video-off" class="size-5" />
        </span>
        <div class="space-y-1">
          <p class="text-sm font-semibold text-highlighted">{{ t('widget.web.youtube.blocked') }}</p>
          <p class="text-xs leading-5 text-muted">{{ youtubeErrorText }}</p>
        </div>
        <div class="flex flex-wrap justify-center gap-1.5">
          <a
            v-if="youtubeFallbackUrl"
            class="web-embed-action-btn web-embed-action-btn--server"
            :href="youtubeFallbackUrl"
            target="_blank"
            rel="noopener noreferrer"
          >
            <UIcon name="i-lucide-external-link" class="size-3.5 shrink-0" />
            <span>{{ t('widget.web.youtube.openOnYoutube') }}</span>
          </a>
          <button
            type="button"
            class="web-embed-action-btn"
            @click="retryYoutube"
          >
            <UIcon name="i-lucide-refresh-cw" class="size-3.5 shrink-0" />
            <span>{{ t('widget.video.retry') }}</span>
          </button>
        </div>
      </div>
    </div>

    <div
      v-else-if="media.kind === 'iframe'"
      class="web-embed-viewport"
      :style="webZoomStyle"
    >
      <div class="web-embed-scaled">
        <iframe
          :key="`${media.provider}:${media.url}:${youtubeAttempt}`"
          ref="embedFrameEl"
          class="web-embed-frame border-0"
          :src="iframeSrc"
          :title="media.title"
          :allow="media.allow"
          :sandbox="media.sandbox"
          :allowfullscreen="!media.allow.includes('fullscreen')"
          loading="lazy"
          :referrerpolicy="media.referrerPolicy || 'strict-origin-when-cross-origin'"
          @load="watchYoutubeFrame"
        />
      </div>
    </div>

    <div
      v-if="media.kind === 'iframe' && media.provider === 'web'"
      class="web-embed-toolbar absolute bottom-2 right-2 z-10 flex items-center gap-1"
    >
      <div
        v-if="remoteUrl || serverHtml || !blockedWeb"
        class="web-embed-zoom-group"
      >
        <UTooltip :text="t('widget.zoomOut')">
          <button
            type="button"
            class="web-embed-toolbar-btn web-embed-toolbar-btn--neutral web-embed-toolbar-btn--square"
            :aria-label="t('widget.zoomOut')"
            :disabled="webZoom <= WEB_ZOOM_MIN"
            @click="changeWebZoom(-WEB_ZOOM_STEP)"
          >
            <UIcon name="i-lucide-zoom-out" class="size-3.5 shrink-0" />
          </button>
        </UTooltip>
        <UTooltip :text="t('widget.resetZoom', { pct: Math.round(webZoom * 100) })">
          <button
            type="button"
            class="web-embed-toolbar-btn web-embed-toolbar-btn--neutral web-embed-zoom-reset"
            :aria-label="t('widget.resetZoom', { pct: Math.round(webZoom * 100) })"
            @click="resetWebZoom"
          >
            {{ webZoomLabel }}
          </button>
        </UTooltip>
        <UTooltip :text="t('widget.zoomIn')">
          <button
            type="button"
            class="web-embed-toolbar-btn web-embed-toolbar-btn--neutral web-embed-toolbar-btn--square"
            :aria-label="t('widget.zoomIn')"
            :disabled="webZoom >= WEB_ZOOM_MAX"
            @click="changeWebZoom(WEB_ZOOM_STEP)"
          >
            <UIcon name="i-lucide-zoom-in" class="size-3.5 shrink-0" />
          </button>
        </UTooltip>
      </div>

      <UTooltip
        v-if="remoteUrl"
        :text="remoteViewportMode === 'desktop' ? t('widget.web.widgetViewport') : t('widget.web.desktopViewport')"
      >
        <button
          type="button"
          class="web-embed-toolbar-btn web-embed-toolbar-btn--neutral web-embed-toolbar-btn--square"
          :aria-label="remoteViewportMode === 'desktop' ? t('widget.web.widgetViewport') : t('widget.web.desktopViewport')"
          :disabled="remoteLoading"
          @click="toggleRemoteViewportMode"
        >
          <UIcon :name="remoteViewportMode === 'desktop' ? 'i-lucide-monitor' : 'i-lucide-minimize-2'" class="size-3.5 shrink-0" />
        </button>
      </UTooltip>

      <UTooltip v-if="remoteUrl" :text="t('widget.web.reloadRemote')">
        <button
          type="button"
          class="web-embed-toolbar-btn web-embed-toolbar-btn--neutral web-embed-toolbar-btn--square"
          :aria-label="t('widget.web.reloadRemote')"
          :disabled="remoteLoading"
          @click="useRemoteBrowser"
        >
          <UIcon name="i-lucide-refresh-cw" class="size-3.5 shrink-0" />
        </button>
      </UTooltip>

      <UTooltip
        v-if="!serverHtml && !remoteUrl && !blockedWeb"
        :text="canServerPreview ? t('widget.web.serverServiceHint') : paidHint"
      >
        <button
          type="button"
          class="web-embed-toolbar-btn web-embed-toolbar-btn--server"
          :disabled="serverLoading"
          @click="useServerService"
        >
          <UIcon
            :name="canServerPreview ? 'i-lucide-server-cog' : 'i-lucide-lock'"
            class="size-3.5 shrink-0"
          />
          <span>{{ serverActionLabel }}</span>
        </button>
      </UTooltip>
      <UTooltip
        v-if="!remoteUrl && (serverHtml || (!blockedWeb && serverError))"
        :text="canRemoteBrowser ? t('widget.web.remoteBrowserHint') : paidHint"
      >
        <button
          type="button"
          class="web-embed-toolbar-btn web-embed-toolbar-btn--remote"
          :disabled="remoteLoading"
          @click="useRemoteBrowser"
        >
          <UIcon :name="remoteActionIcon" class="size-3.5 shrink-0" />
          <span>{{ remoteActionLabel }}</span>
        </button>
      </UTooltip>
      <a
        class="web-embed-toolbar-btn web-embed-toolbar-btn--neutral"
        :href="media.url"
        target="_blank"
        rel="noopener noreferrer"
      >
        <UIcon name="i-lucide-external-link" class="size-3.5 shrink-0" />
        <span>{{ t('widget.web.openOriginal') }}</span>
      </a>
    </div>

    <div v-if="media.kind === 'video'" class="relative h-full w-full">
      <video
        ref="directVideoEl"
        :key="`${media.provider}:${media.url}`"
        class="h-full w-full bg-black"
        :title="media.title"
        controls
        playsinline
        preload="metadata"
      >
        <source v-if="!isDirectHls" :src="media.url" :type="media.contentType">
      </video>
      <div
        v-if="videoLoading || videoError"
        class="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/60 px-5 text-center text-white"
      >
        <template v-if="videoLoading">
          <UIcon name="i-lucide-loader-2" class="size-5 animate-spin" />
          <p class="text-xs leading-5 text-white/70">{{ videoUsingRelay ? t('widget.video.loadingViaRelay') : t('widget.video.loading') }}</p>
        </template>
        <template v-else>
          <UIcon name="i-lucide-video-off" class="size-5 text-white/70" />
          <p class="text-xs leading-5 text-white/70">{{ videoError }}</p>
          <button
            type="button"
            class="web-embed-toolbar-btn web-embed-toolbar-btn--neutral pointer-events-auto"
            @click="retryDirectVideo"
          >
            <UIcon name="i-lucide-refresh-cw" class="size-3.5 shrink-0" />
            <span>{{ t('widget.video.retry') }}</span>
          </button>
        </template>
      </div>
    </div>
  </div>
</template>

<style scoped>
.web-embed-viewport {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
}

.web-embed-native {
  position: absolute;
  inset: 0;
}

.web-embed-scaled {
  position: absolute;
  inset: 0;
  width: calc(100% / var(--web-embed-zoom));
  height: calc(100% / var(--web-embed-zoom));
  transform: scale(var(--web-embed-zoom));
  transform-origin: top left;
}

.web-embed-frame {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}

.web-embed-viewport--desktop {
  overflow: auto;
  scrollbar-width: thin;
  scrollbar-color: color-mix(in oklch, var(--ui-text-muted) 45%, transparent) transparent;
}

.web-embed-viewport--desktop .web-embed-native {
  position: relative;
  width: var(--web-embed-layout-width);
  height: var(--web-embed-layout-height);
  min-width: 100%;
  min-height: 100%;
}

.web-embed-viewport--desktop .web-embed-scaled {
  width: var(--web-embed-native-width);
  height: var(--web-embed-native-height);
}

.web-embed-viewport--desktop::-webkit-scrollbar {
  width: 0.5rem;
  height: 0.5rem;
}

.web-embed-viewport--desktop::-webkit-scrollbar-track {
  background: transparent;
}

.web-embed-viewport--desktop::-webkit-scrollbar-thumb {
  border-radius: 9999px;
  background: color-mix(in oklch, var(--ui-text-muted) 38%, transparent);
}

.web-embed-access-badge {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  min-height: 1.75rem;
  padding: 0 0.625rem;
  border-radius: 9999px;
  color: #22c55e;
  background: color-mix(in oklch, #22c55e 12%, var(--ui-bg-elevated));
  border: 1px solid color-mix(in oklch, #22c55e 28%, transparent);
  font-size: 0.6875rem;
  font-weight: 650;
}

.web-embed-toolbar {
  opacity: 0.36;
  transition: opacity 0.16s ease;
}

.web-embed-toolbar:hover,
.web-embed-toolbar:focus-within {
  opacity: 1;
}

.web-embed-action-btn,
.web-embed-toolbar-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.375rem;
  border: 1px solid var(--ui-border);
  border-radius: 0.5rem;
  background: color-mix(in oklch, var(--ui-bg-elevated) 88%, transparent);
  color: var(--ui-text-highlighted);
  cursor: pointer;
  box-shadow: 0 10px 24px -18px rgb(0 0 0 / 0.45);
  backdrop-filter: blur(16px) saturate(150%);
  -webkit-backdrop-filter: blur(16px) saturate(150%);
  transition: background-color 0.16s ease, border-color 0.16s ease, color 0.16s ease, transform 0.16s ease;
}

.web-embed-action-btn {
  min-height: 2rem;
  padding: 0 0.75rem;
  font-size: 0.75rem;
  font-weight: 650;
}

.web-embed-toolbar-btn {
  min-height: 1.75rem;
  padding: 0 0.55rem;
  font-size: 0.6875rem;
  font-weight: 650;
  text-decoration: none;
}

.web-embed-toolbar-btn--square {
  width: 1.75rem;
  padding: 0;
}

.web-embed-zoom-group {
  display: inline-flex;
  align-items: center;
  gap: 0.125rem;
  padding: 0.125rem;
  border: 1px solid var(--ui-border);
  border-radius: 0.625rem;
  background: color-mix(in oklch, var(--ui-bg-elevated) 82%, transparent);
  box-shadow: 0 10px 24px -18px rgb(0 0 0 / 0.45);
  backdrop-filter: blur(16px) saturate(150%);
  -webkit-backdrop-filter: blur(16px) saturate(150%);
}

.web-embed-zoom-reset {
  min-width: 2.75rem;
  font-variant-numeric: tabular-nums;
}

.web-embed-action-btn--server,
.web-embed-toolbar-btn--server {
  border-color: color-mix(in oklch, var(--ui-primary) 38%, var(--ui-border));
  background: color-mix(in oklch, var(--ui-primary) 16%, var(--ui-bg-elevated));
  color: var(--ui-primary);
}

.web-embed-action-btn--remote,
.web-embed-toolbar-btn--remote {
  border-color: color-mix(in oklch, #22c55e 42%, var(--ui-border));
  background: color-mix(in oklch, #22c55e 16%, var(--ui-bg-elevated));
  color: #22c55e;
}

.web-embed-toolbar-btn--neutral {
  color: var(--ui-text-highlighted);
}

.web-embed-action-btn:hover,
.web-embed-toolbar-btn:hover {
  background: var(--ui-bg-accented);
  transform: translateY(-1px);
}

.web-embed-action-btn:focus-visible,
.web-embed-toolbar-btn:focus-visible {
  outline: 2px solid color-mix(in oklch, var(--ui-primary) 70%, white);
  outline-offset: 2px;
}

.web-embed-action-btn:disabled,
.web-embed-toolbar-btn:disabled {
  cursor: not-allowed;
  opacity: 0.62;
  transform: none;
}
</style>
