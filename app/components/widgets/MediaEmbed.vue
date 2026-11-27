<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { EmbeddedMedia, WebEmbedBlock } from '~/widgets/embedMedia'
import { youtubeWatchUrl } from '~/widgets/embedMedia'
import { isPlanRefusal, postEmbedJson } from '~/widgets/webEmbedRoutes'
import {
  groupOf,
  groupOpening,
  liveByGroup,
  pendingJoin,
  registerCloudBrowser,
  setGroup,
  spawnedAt
} from '~/widgets/cloudBrowserRegistry'
import type { CloudBrowserPage } from '~/composables/widgets/useCloudBrowser'
import { finderEntries } from '~/widgets/widgetFinder'
import { hostOf, isKnownBlocked, rememberHostVerdict, type HostVerdict } from '~/widgets/knownBlockedSites'
import { notify } from '~/utils/notify'

const props = defineProps<{
  media: EmbeddedMedia
  /** The widget this embed belongs to. Its cloud browser keeps the widget's own
   *  sign-ins and last page server-side, keyed by this id. */
  widgetId?: string | null
  /** Open the cloud browser on its own when a web page refuses to be framed. Only a
   *  real widget sets it: a cloud browser is billed while it runs, so a surface that
   *  merely previews a link never starts one unasked. */
  autoBrowser?: boolean
}>()
const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { openAuth } = useAuthModal()
const { ensureLoaded, runtimeConnFor } = useConnections()
const { connectionsOpen, connectionsTab, selectedVenueId } = useConnectionsPanel()
// Which rungs of the ladder this account has. Every paid plan (Lite and up) has the
// cloud browser and the server copy; the plain iframe needs a plan to insert at all.
const webAccess = useWebEmbedAccess()
const { canRemoteBrowser } = webAccess
// Where a link's new tab lands as a widget of its own (beside this one).
const dashboards = useDashboards()
// The Nexow browser extension: when present, OAuth sign-ins inside this frame hop
// to a real browser tab, and the frame reloads once that tab closes.
const nexowExt = useNexowExtension()

type WebEmbedCheckResponse = {
  finalUrl?: string
  embeddable?: boolean
  block?: WebEmbedBlock
  /** The shared site list's verdict on the whole host (see knownBlockedSites). */
  hostVerdict?: HostVerdict
}

type WebEmbedServerResponse = {
  html?: string
  finalUrl?: string
  truncated?: boolean
}

const rootEl = ref<HTMLElement | null>(null)
const serverLoading = ref(false)
const serverHtml = ref('')
const serverError = ref<string | null>(null)
const remoteViewportMode = ref<'desktop' | 'fit'>('desktop')
const accessError = ref<string | null>(null)
/** Where the automatic climb for a blocked page stands: opening the cloud browser
 *  (or, failing that, the server copy), or out of options. */
const webPhase = ref<'idle' | 'opening' | 'failed'>('idle')
/** This device already knows the page's host refuses framing, so the iframe is
 *  never mounted at all (see ~/widgets/knownBlockedSites). */
const knownBlocked = ref(false)
const localBlock = ref<WebEmbedBlock | null>(null)
const embedFrameEl = ref<HTMLIFrameElement | null>(null)
/** The cloud browser's live view. */
const remoteFrameEl = ref<HTMLIFrameElement | null>(null)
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
const isWebPage = computed(() => props.media.kind === 'iframe' && props.media.provider === 'web')
// A Browserbase key of the user's own. Optional: the deployment's key covers paid
// accounts, and this is a bring-your-own-bill override. It is only ever ASKED for
// when the server says it has no key of its own.
const browserbaseConnection = computed(() => {
  const conn = runtimeConnFor('browserbase')
  return conn?.apiKey?.trim() ? conn : null
})
const hasBrowserbaseConnection = computed(() => !!browserbaseConnection.value)

// On screen in a foregrounded tab: a cloud browser is billed while it runs, so it is
// only held while someone could be looking at it (see useCloudBrowser).
const onScreen = useInViewport(rootEl)

const cloud = useCloudBrowser({
  url: () => (isWebPage.value ? props.media.url : null),
  widgetId: () => props.widgetId ?? null,
  viewport: () => remoteBrowserViewport(),
  ownKey: () => {
    const conn = browserbaseConnection.value
    return conn ? { apiKey: conn.apiKey!, projectId: conn.meta?.projectId as string | undefined } : null
  },
  visible: onScreen,
  // Never through a press's gates: a reopen nobody clicked must not pop the plans page.
  reopen: () => (canRemoteBrowser.value ? openCloudBrowser({ auto: true }) : cloud.close())
})
const remoteUrl = cloud.viewerUrl
const cloudPaused = cloud.paused
// Let the Copilot's web_widget tool find this widget's cloud browser by id (and ask it to
// open through the same gates a press would). Only a real widget has an id.
let unregisterCloud: (() => void) | null = null
watch(
  () => props.widgetId,
  (id) => {
    unregisterCloud?.()
    unregisterCloud = id
      ? registerCloudBrowser(id, {
        sessionId: () => cloud.currentSessionId(),
        keyBody: () => cloud.keyBody(),
        // Already open, or on its way: nothing to do. Opening again would supersede the
        // open in flight — a whole billed session thrown away for the same page.
        open: () => (webPhase.value === 'opening' || remoteLoading.value || cloud.currentSessionId()
          ? Promise.resolve()
          : openCloudBrowser({ auto: true })),
        touch: () => cloud.touch(),
        pageId: () => cloud.currentPageId(),
        lastError: () => failureDetail.value
      })
      : null
  },
  { immediate: true }
)
onBeforeUnmount(() => { unregisterCloud?.(); unregisterCloud = null })
const remoteLoading = cloud.loading
const needsOwnKey = cloud.needsOwnKey

const signInRequirement = computed(() => t('widget.web.signInRequired'))
const upgradeRequirement = computed(() => t('widget.web.tierRequired', { tier: webAccess.planName('remoteBrowser') }))
const cameraFacing = computed(() =>
  props.media.kind === 'camera' ? props.media.facingMode : undefined
)

const blockedWeb = computed(() =>
  isWebPage.value &&
  !!((props.media.kind === 'iframe' && props.media.blocked) || localBlock.value || knownBlocked.value)
)

/** The blocked page has nothing to offer this account but a way in: signed out, or
 *  on a plan without the cloud browser. */
const blockedLocked = computed(() => !isSignedIn.value || !canRemoteBrowser.value || !!accessError.value)

const webHost = computed(() => (isWebPage.value ? hostOf(props.media.url) ?? props.media.url : ''))

/** The one line under "This site couldn't be opened": the cloud browser's own
 *  reason first (it is the rung that was really tried), then the server copy's. */
const failureDetail = computed(() => {
  if (needsOwnKey.value && !hasBrowserbaseConnection.value) return t('widget.web.needsBrowserbase')
  return cloud.error.value || serverError.value || ''
})

/** The provider is full (a wait fixes it), as opposed to the site refusing us. */
const failureBusy = computed(() => /capacity/i.test(failureDetail.value))
const RETRY_AFTER_S = 15
const retryIn = ref(0)
let retryTimer: ReturnType<typeof setInterval> | null = null
function stopRetryCountdown(): void {
  if (retryTimer) clearInterval(retryTimer)
  retryTimer = null
  retryIn.value = 0
}
// At capacity: one automatic retry after a short countdown, cancelled by any press.
watch(() => webPhase.value === 'failed' && failureBusy.value, (busy) => {
  stopRetryCountdown()
  if (!busy) return
  retryIn.value = RETRY_AFTER_S
  retryTimer = setInterval(() => {
    if (--retryIn.value > 0) return
    stopRetryCountdown()
    void retryCloudBrowser()
  }, 1000)
})

const webZoomLabel = computed(() => `${Math.round(webZoom.value * 100)}%`)
const webZoomStyle = computed(() => ({
  '--web-embed-zoom': webZoom.value,
  '--web-embed-native-width': `${REMOTE_DESKTOP_VIEWPORT.width}px`,
  '--web-embed-native-height': `${REMOTE_DESKTOP_VIEWPORT.height}px`,
  '--web-embed-layout-width': `${Math.round(REMOTE_DESKTOP_VIEWPORT.width * webZoom.value)}px`,
  '--web-embed-layout-height': `${Math.round(REMOTE_DESKTOP_VIEWPORT.height * webZoom.value)}px`
} as Record<string, number | string>))

async function checkWebBlock(): Promise<void> {
  const seq = ++checkSeq
  localBlock.value = null
  if (props.media.kind !== 'iframe' || props.media.provider !== 'web' || props.media.blocked) return
  if (typeof window === 'undefined' || typeof fetch !== 'function') return
  const url = props.media.url
  try {
    const check = await postEmbedJson<WebEmbedCheckResponse>('/api/embeds/web/check', { url })
    if (seq !== checkSeq) return
    rememberHostVerdict(url, check.hostVerdict)
    localBlock.value = check.embeddable === false && check.block ? check.block : null
    // This device thought the host refused framing, but this page frames fine: give
    // it back its iframe — unless the cloud browser is already up, in which case the
    // page is showing and tearing it down would only flash.
    if (check.embeddable !== false && knownBlocked.value && !remoteUrl.value && !remoteLoading.value) {
      knownBlocked.value = false
    }
  } catch (err) {
    console.warn('[nexow] web embed component preflight failed', err)
  }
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

/** When the live view last reopened itself after a disconnect — at most once a minute,
 *  so a session that dies on arrival lands on Try again instead of a loop. */
let lastDisconnectReopen = 0

/** A tab that closes itself this soon after it became a widget was a popup (an OAuth
 *  sign-in, say): its widget goes with it. */
const POPUP_TAB_MS = 2 * 60_000
/** At most this many widgets from one browser's tabs: a page that spews popups must not
 *  bury the canvas. */
const MAX_TAB_WIDGETS = 8

/** Close a widget that was made from a tab — its tab is gone — and take it out of the
 *  history (its sign-ins stay: the widget it was opened from still uses them). */
async function dropTabWidget(widgetId: string): Promise<void> {
  spawnedAt.delete(widgetId)
  const at = finderEntries(dashboards.workspaces.value).find((e) => e.widgetId === widgetId)
  if (at) await dashboards.removeWidget(at.dashboardId, widgetId, { archive: false })
  void postEmbedJson('/api/embeds/web/sessions', { op: 'forget', widgetId, ...cloud.keyBody() }).catch(() => {})
}

/**
 * The live view says it disconnected: the whole browser ended (timed out, released
 * elsewhere), or only this widget's tab closed (the page closed itself). One look at the
 * session's tabs tells them apart. Then reopen if anyone is looking — the same page and
 * sign-ins — else let it be until the widget is back on screen.
 */
async function onRemoteDisconnected(): Promise<void> {
  const mine = cloud.currentPageId()
  const tabs = await cloud.pages()
  const sessionAlive = Array.isArray(tabs)
  if (sessionAlive && mine && !tabs.some((p) => p.id === mine) && props.widgetId) {
    const at = spawnedAt.get(props.widgetId)
    if (at && Date.now() - at < POPUP_TAB_MS) {
      cloud.ended('tab')
      await dropTabWidget(props.widgetId)
      return
    }
  }
  cloud.ended(sessionAlive ? 'tab' : 'session')
  if (onScreen.value && !cloudPaused.value && Date.now() - lastDisconnectReopen > 60_000) {
    lastDisconnectReopen = Date.now()
    void openCloudBrowser({ auto: true })
  } else if (onScreen.value && blockedWeb.value) {
    webPhase.value = 'failed'
  }
}

// ---- tabs → widgets: a link that opens a new tab in the live view becomes a widget
// beside this one, showing that tab of the same browser. A cross-origin frame says
// nothing about what happens inside it, so while it has focus (someone is using it) the
// session's tabs are polled, and a tab no widget shows is given one. ----
const TAB_POLL_MS = 3000
let tabPoll: ReturnType<typeof setInterval> | null = null
/** Tabs this widget has already placed, or passed over. */
const seenTabs = new Set<string>()

function stopTabWatch(): void {
  if (tabPoll) clearInterval(tabPoll)
  tabPoll = null
}

function startTabWatch(): void {
  if (tabPoll || !props.widgetId) return
  tabPoll = setInterval(() => void pollTabs(), TAB_POLL_MS)
  void pollTabs()
}

async function pollTabs(): Promise<void> {
  const frame = remoteFrameEl.value
  const widgetId = props.widgetId
  if (!frame || !widgetId || document.activeElement !== frame) return stopTabWatch()
  const sessionId = cloud.currentSessionId()
  const group = groupOf(widgetId)
  const live = liveByGroup.get(group)
  // An open in flight would show its own tab here before it is bound to its widget.
  if (!sessionId || !live || live.sessionId !== sessionId || live.joining > 0 || groupOpening.has(group)) return
  const tabs = await cloud.pages()
  if (!Array.isArray(tabs) || liveByGroup.get(group) !== live || live.joining > 0) return

  const open = new Set(tabs.map((p) => p.id))
  for (const [w, pageId] of live.pages) {
    const at = spawnedAt.get(w)
    if (w !== widgetId && at && !open.has(pageId) && Date.now() - at < POPUP_TAB_MS) void dropTabWidget(w)
  }
  const shown = new Set(live.pages.values())
  for (const tab of tabs) {
    if (shown.has(tab.id) || seenTabs.has(tab.id)) continue
    // about:blank (or a page the URL gate refuses) for now: asked again next round.
    if (!tab.url) continue
    seenTabs.add(tab.id)
    // ponytail: a fixed cap per browser; a per-screen budget if pages ever need more.
    if (live.pages.size > MAX_TAB_WIDGETS) continue
    void openTabWidget(tab, widgetId, group)
  }
}

/** Give a tab a widget of its own, beside the one it was opened from. */
async function openTabWidget(tab: CloudBrowserPage, openerId: string, group: string): Promise<void> {
  const live = liveByGroup.get(group)
  if (!live || !tab.url) return
  const childId = await dashboards.addSiteWidget({ url: tab.url, near: openerId })
  if (!childId) return
  setGroup(childId, group)
  live.pages.set(childId, tab.id)
  pendingJoin.set(childId, { sessionId: live.sessionId, pageId: tab.id, parentWidgetId: openerId })
  spawnedAt.set(childId, Date.now())
}

function onFrameMessage(event: MessageEvent): void {
  // The live view says its session is over (timed out, released elsewhere, the
  // provider's doing). The page it shows is a dead "disconnected" notice: reopen on
  // the same page and sign-ins if anyone is looking, otherwise just let it go.
  if (event.data === 'browserbase-disconnected' && remoteFrameEl.value && event.source === remoteFrameEl.value.contentWindow) {
    void onRemoteDisconnected()
    return
  }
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

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** The script-free copy of the page, fetched by our server. The last thing a blocked
 *  page can show when the cloud browser could not open it. */
async function useServerService(): Promise<boolean> {
  if (props.media.kind !== 'iframe' || props.media.provider !== 'web') return false
  if (!requireAdvancedAccess('serverPreview')) return false
  serverLoading.value = true
  serverError.value = null
  try {
    if (typeof window === 'undefined' || typeof fetch !== 'function') throw new Error('Server service is unavailable')
    const res = await postEmbedJson<WebEmbedServerResponse>('/api/embeds/web/server', { url: props.media.url })
    if (!res.html) throw new Error('Server service returned an empty preview')
    serverHtml.value = res.html
    return true
  } catch (err) {
    // A 402 means the client's idea of the plan is staler than the server's — a
    // lapse that hasn't reached /api/billing/balance yet. Not a failure of the tool:
    // the panel then says what the rung costs instead of "couldn't load this site".
    if (isPlanRefusal(err)) accessError.value = upgradeRequirement.value
    else serverError.value = errorText(err)
    return false
  } finally {
    serverLoading.value = false
  }
}

/**
 * Open the page in the widget's cloud browser — and when even that can't get in
 * (after the server has already retried through the residential proxy), fall back
 * to the server's copy of a blocked page on its own. Only when both fail does the
 * widget say so, with a way to try again.
 */
async function openCloudBrowser(opts: { auto?: boolean } = {}): Promise<void> {
  if (!isWebPage.value) return
  if (!requireAdvancedAccess('remoteBrowser')) return
  webPhase.value = 'opening'
  await ensureLoaded()
  const outcome = await cloud.open()
  if (outcome === 'superseded') return
  if (outcome === 'ok') {
    webZoom.value = 1
    serverHtml.value = ''
    serverError.value = null
    webPhase.value = 'idle'
    return
  }
  if (outcome === 'plan') {
    accessError.value = upgradeRequirement.value
    webPhase.value = 'idle'
    return
  }
  // No cloud browser on this deployment: only a press opens Connections for a key of
  // their own — an automatic open must not throw a panel at someone just reading.
  if (outcome === 'unconfigured' && !hasBrowserbaseConnection.value && !opts.auto) openBrowserbaseConnector()
  if (!blockedWeb.value) {
    // A page that frames fine is still on screen in its iframe — the fallback. A press
    // that did nothing says why; an automatic open says nothing (every website widget
    // opens this way, and one toast per widget when the provider is down is noise).
    webPhase.value = 'idle'
    if (!opts.auto) notify({ level: 'warn', title: t('widget.web.cloudFailed'), description: failureDetail.value || undefined, source: 'web-embed', force: true })
    return
  }
  if (!serverHtml.value && await useServerService()) {
    webPhase.value = 'idle'
    return
  }
  webPhase.value = serverHtml.value ? 'idle' : 'failed'
}

/** The failed panel's Try again: a deliberate press, so it re-arms everything. */
async function retryCloudBrowser(): Promise<void> {
  // No cloud browser on this deployment and no key of their own yet: the press means
  // "let me add one", and it stays a failure until they have.
  if (needsOwnKey.value && !hasBrowserbaseConnection.value) {
    openBrowserbaseConnector()
    return
  }
  stopRetryCountdown()
  cloud.reset()
  serverError.value = null
  accessError.value = null
  await openCloudBrowser()
}

/** Back to the plain iframe, for a page that frames fine. The browser is handed back
 *  (its sign-ins stay saved for next time). */
async function closeCloudBrowser(): Promise<void> {
  webZoom.value = 1
  await cloud.close()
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
  if (remoteUrl.value) await openCloudBrowser()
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
    // Pointed somewhere else: hand the old browser back, don't just forget it.
    void cloud.close()
    cloud.reset()
    webPhase.value = 'idle'
    remoteViewportMode.value = 'desktop'
    accessError.value = null
    // Read synchronously, before the iframe can mount: a host this device already
    // knows refuses framing goes straight to the cloud browser.
    knownBlocked.value = props.media.kind === 'iframe' && props.media.provider === 'web' &&
      !props.media.blocked && isKnownBlocked(props.media.url)
    webZoom.value = 1
    youtubeErrorCode.value = null
    stopYoutubeHandshake()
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

/** The URL whose refusal already started the automatic climb. Keyed by URL so
 *  re-pointing the widget re-arms it, while a failure is never retried in a loop —
 *  after one attempt, the failed panel's Try again is the way back. */
let autoOpenedUrl = ''

/**
 * Every website widget is a cloud browser — its own sign-ins, kept server-side — so a
 * paid account gets the page in one as soon as the widget is on screen. A page that
 * frames fine keeps its plain iframe meanwhile, and as the fallback when the cloud
 * browser can't open; a blocked one climbs to the server copy last.
 *
 * Registered AFTER the media watcher above, which resets everything on every media
 * change: reversed, this one's immediate run would start a session the reset then
 * releases. It watches the entitlement and the sign-in because both resolve
 * asynchronously, and `onScreen` because a widget on a screen nobody is looking at
 * must not start a billed browser at boot.
 */
let autoOpenTimer: ReturnType<typeof setTimeout> | null = null
watch(
  [canRemoteBrowser, isSignedIn, onScreen],
  ([entitled, signedIn, visible]) => {
    if (autoOpenTimer) clearTimeout(autoOpenTimer)
    autoOpenTimer = null
    if (!entitled || !signedIn || !visible || !props.autoBrowser) return
    // ponytail: useInViewport says `true` until the shared observer's first report, so
    // every mounted widget would open at boot. A short wait lets that report land; a
    // per-target "reported" flag in useInViewport is the exact fix if this ever misfires.
    autoOpenTimer = setTimeout(() => {
      autoOpenTimer = null
      if (!onScreen.value || !isWebPage.value) return
      if (remoteUrl.value || remoteLoading.value || serverHtml.value || serverLoading.value || cloudPaused.value) return
      if (autoOpenedUrl === props.media.url) return
      autoOpenedUrl = props.media.url
      void openCloudBrowser({ auto: true })
    }, 250)
  },
  { immediate: true }
)

// A press inside the live view moves focus into its iframe — the one sign of use a
// cross-origin frame gives the page around it. It keeps the browser from pausing, and
// watches for the tabs its links open.
function onWindowBlur(): void {
  if (!remoteFrameEl.value || document.activeElement !== remoteFrameEl.value) return
  cloud.touch()
  startTabWatch()
}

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
  window.addEventListener('blur', onWindowBlur)
  isMounted = true
  if (props.media.kind === 'video') void setupDirectVideo(false)
})

onBeforeUnmount(() => {
  stopRetryCountdown()
  window.removeEventListener('message', onFrameMessage)
  window.removeEventListener('blur', onWindowBlur)
  if (autoOpenTimer) clearTimeout(autoOpenTimer)
  stopTabWatch()
  stopYoutubeHandshake()
  teardownDirectVideo()
  // The cloud browser releases itself (useCloudBrowser's own unmount hook).
  resizeObserver?.disconnect()
  resizeObserver = null
})
</script>

<template>
  <div ref="rootEl" class="absolute inset-0 bg-black">
    <WidgetsCameraEmbed
      v-if="media.kind === 'camera'"
      :title="media.title"
      :facing-mode="cameraFacing"
    />

    <WidgetsPcEmbed
      v-else-if="media.kind === 'pc'"
      :vm-id="media.vmId"
      :title="media.title"
    />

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
            ref="remoteFrameEl"
            class="web-embed-frame border-0 bg-black"
            :src="remoteUrl"
            :title="`${media.title} cloud browser`"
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
      <!-- Signed out, or on a plan without the cloud browser: the way in. -->
      <div v-if="blockedLocked" class="web-embed-state max-w-[22rem] space-y-3" data-state="locked">
        <span class="web-embed-state-icon mx-auto">
          <UIcon name="i-lucide-globe-lock" class="size-5" />
        </span>
        <div class="space-y-1">
          <p class="text-sm font-semibold text-highlighted">{{ t('widget.web.blocked') }}</p>
          <p class="text-xs leading-5 text-muted">
            {{ isSignedIn ? t('widget.web.blockedLocked', { tier: webAccess.planName('remoteBrowser') }) : signInRequirement }}
          </p>
        </div>
        <div class="flex flex-wrap justify-center gap-1.5">
          <button
            v-if="!isSignedIn"
            type="button"
            class="web-embed-action-btn web-embed-action-btn--primary"
            @click="openAdvancedAuth"
          >
            <UIcon name="i-lucide-log-in" class="size-3.5 shrink-0" />
            <span>{{ t('widget.web.signIn') }}</span>
          </button>
          <button
            v-else
            type="button"
            class="web-embed-action-btn web-embed-action-btn--primary"
            @click="webAccess.promptUpgrade()"
          >
            <UIcon name="i-lucide-sparkles" class="size-3.5 shrink-0" />
            <span>{{ t('widget.web.seePlans') }}</span>
          </button>
          <a class="web-embed-action-btn" :href="media.url" target="_blank" rel="noopener noreferrer">
            <UIcon name="i-lucide-external-link" class="size-3.5 shrink-0" />
            <span>{{ t('widget.web.openOriginal') }}</span>
          </a>
        </div>
      </div>

      <!-- The cloud browser and the server copy both failed. -->
      <div v-else-if="webPhase === 'failed'" class="web-embed-failed" data-state="failed" role="alert">
        <span class="web-embed-failed-icon" :class="{ 'web-embed-failed-icon--busy': failureBusy }">
          <UIcon :name="failureBusy ? 'i-lucide-hourglass' : 'i-lucide-globe-x'" class="size-6" />
        </span>
        <div class="space-y-1.5">
          <p class="text-base font-semibold text-highlighted">
            {{ failureBusy ? t('widget.web.cloudBusy') : t('widget.web.cloudFailed') }}
          </p>
          <p class="mx-auto max-w-[19rem] text-xs leading-5 text-muted">
            {{ failureBusy ? t('widget.web.cloudBusyHint', { host: webHost }) : (failureDetail || t('widget.web.cloudFailedHint', { host: webHost })) }}
          </p>
        </div>
        <div class="flex w-full max-w-[16rem] flex-col gap-2">
          <button type="button" class="web-embed-action-btn web-embed-action-btn--primary web-embed-action-btn--wide" @click="retryCloudBrowser">
            <UIcon
              :name="needsOwnKey && !hasBrowserbaseConnection ? 'i-lucide-plug' : 'i-lucide-refresh-cw'"
              class="size-3.5 shrink-0"
            />
            <span>
              {{ needsOwnKey && !hasBrowserbaseConnection ? t('widget.web.addBrowserbaseKey') : t('widget.web.retry') }}
              <template v-if="retryIn > 0"> · {{ retryIn }}s</template>
            </span>
          </button>
          <a class="web-embed-action-btn web-embed-action-btn--wide" :href="media.url" target="_blank" rel="noopener noreferrer" @click="stopRetryCountdown">
            <UIcon name="i-lucide-external-link" class="size-3.5 shrink-0" />
            <span>{{ t('widget.web.openOriginal') }}</span>
          </a>
        </div>
      </div>

      <!-- Opening: the widget is on its way to the page. -->
      <div
        v-else-if="autoBrowser || webPhase === 'opening'"
        class="web-embed-state max-w-[22rem] space-y-3"
        data-state="opening"
        role="status"
      >
        <UIcon name="i-lucide-loader-2" class="mx-auto size-6 animate-spin text-muted" />
        <div class="space-y-1">
          <p class="text-sm font-semibold text-highlighted">{{ t('widget.web.cloudOpening', { host: webHost }) }}</p>
          <p class="text-xs leading-5 text-muted">
            {{ serverLoading ? t('widget.web.cloudFallback') : t('widget.web.cloudOpeningHint') }}
          </p>
        </div>
      </div>

      <!-- A surface that does not open browsers on its own: one press to open it. -->
      <div v-else class="web-embed-state max-w-[22rem] space-y-3" data-state="idle">
        <p class="text-sm font-semibold text-highlighted">{{ t('widget.web.blocked') }}</p>
        <button
          type="button"
          class="web-embed-action-btn web-embed-action-btn--primary"
          @click="openCloudBrowser()"
        >
          <UIcon name="i-lucide-cloud" class="size-3.5 shrink-0" />
          <span>{{ t('widget.web.openCloudBrowser') }}</span>
        </button>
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
            class="web-embed-action-btn web-embed-action-btn--primary"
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
      v-if="media.kind === 'iframe' && media.provider === 'web' && webPhase !== 'failed'"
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
          @click="openCloudBrowser()"
        >
          <UIcon name="i-lucide-refresh-cw" class="size-3.5 shrink-0" />
        </button>
      </UTooltip>

      <!-- Back to the plain iframe — only for a page that frames at all. -->
      <UTooltip v-if="remoteUrl && !blockedWeb" :text="t('widget.web.closeCloudBrowser')">
        <button
          type="button"
          class="web-embed-toolbar-btn web-embed-toolbar-btn--neutral web-embed-toolbar-btn--square"
          :aria-label="t('widget.web.closeCloudBrowser')"
          @click="closeCloudBrowser"
        >
          <UIcon name="i-lucide-x" class="size-3.5 shrink-0" />
        </button>
      </UTooltip>

      <!-- For a framed page that misbehaves (a bot check, a sign-in that won't
           stick), or a blocked one showing the server copy: the real thing. -->
      <UTooltip
        v-if="isSignedIn && canRemoteBrowser && !remoteUrl && (!blockedWeb || serverHtml)"
        :text="t('widget.web.cloudBrowserHint')"
      >
        <button
          type="button"
          class="web-embed-toolbar-btn web-embed-toolbar-btn--cloud"
          :disabled="remoteLoading"
          @click="openCloudBrowser()"
        >
          <UIcon
            :name="remoteLoading ? 'i-lucide-loader-2' : 'i-lucide-cloud'"
            class="size-3.5 shrink-0"
            :class="{ 'animate-spin': remoteLoading }"
          />
          <span>{{ remoteLoading ? t('widget.web.opening') : t('widget.web.cloudBrowser') }}</span>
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

    <!-- Paused for want of use: the browser was handed back to stop billing, and comes
         back — same page, same sign-ins — on one press. Covers whatever is under it. -->
    <div
      v-if="isWebPage && cloudPaused"
      class="absolute inset-0 flex items-center justify-center bg-default px-5 text-center text-default"
      data-state="paused"
    >
      <div class="web-embed-state max-w-[22rem] space-y-3">
        <UIcon name="i-lucide-pause-circle" class="mx-auto size-6 text-muted" />
        <p class="text-sm font-semibold text-highlighted">{{ t('widget.web.paused') }}</p>
        <button
          type="button"
          class="web-embed-action-btn web-embed-action-btn--primary"
          @click="cloud.resume()"
        >
          <UIcon name="i-lucide-play" class="size-3.5 shrink-0" />
          <span>{{ t('widget.web.resume') }}</span>
        </button>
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

.web-embed-state-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 2.5rem;
  height: 2.5rem;
  border-radius: 0.625rem;
  border: 1px solid var(--ui-border);
  background: var(--ui-bg-elevated);
  color: var(--ui-text-muted);
}

.web-embed-failed {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 1rem;
  width: 100%;
  max-width: 24rem;
  padding: 1.75rem 1.25rem;
  text-align: center;
  border: 1px solid var(--ui-border);
  border-radius: 1rem;
  background: radial-gradient(120% 80% at 50% 0%, color-mix(in oklch, var(--ui-error) 10%, transparent), transparent 70%), var(--ui-bg-elevated);
}

.web-embed-failed-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 3.25rem;
  height: 3.25rem;
  border-radius: 9999px;
  color: var(--ui-error);
  background: color-mix(in oklch, var(--ui-error) 14%, transparent);
}

.web-embed-failed-icon--busy {
  color: var(--ui-warning);
  background: color-mix(in oklch, var(--ui-warning) 14%, transparent);
}

.web-embed-action-btn--wide {
  width: 100%;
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

.web-embed-action-btn--primary,
.web-embed-toolbar-btn--cloud {
  border-color: color-mix(in oklch, var(--ui-primary) 38%, var(--ui-border));
  background: color-mix(in oklch, var(--ui-primary) 16%, var(--ui-bg-elevated));
  color: var(--ui-primary);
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
