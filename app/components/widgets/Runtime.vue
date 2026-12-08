<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch, watchEffect } from 'vue'
import { mainAppOrigin } from '~/widgets/pwa/origin'
import { installMobileRuntime } from '~/widgets/mobileRuntime'
import type { MobilePersistenceSeed } from '~/widgets/mobilePersistence/client'
import type { PersistenceSnapshot } from '~/widgets/mobilePersistence/journal'
import { hasNativePersistence } from '~/widgets/mobilePersistence/capability'
import { widgetColorsFor, type WidgetTheme } from '~/widgets/theme'
import { RADII, SANS_FONTS } from '~/composables/settings/useAppearance'
import { sandboxSrcdoc, frameKey as buildFrameKey } from '~/widgets/sandbox'
import { ENTRY_PATH, versionFiles, type WidgetFile } from '~/widgets/files'
import { cdnPreloadUrls } from '~/widgets/preload'
import { registerFrameHandler } from '~/widgets/hostMessageRouter'
import { remoteFrame, frameOrigin } from '~/widgets/sandbox/origin'
import { requestWidgetMount, settleWidgetMount } from '~/widgets/mountQueue'
import { trackBootWidget } from '~/widgets/bootGate'
import type { WidgetDataItem, WidgetLogEntry } from '~/widgets/db'
import { useConnections } from '~/composables/connections/useConnections'
import { mobileConnectionsSource } from '~/connections/mobileConnections'
import { useWidgetBridge, type SiteOpenRequest } from '~/composables/widgets/useWidgetBridge'
import { registerWidgetActions, unregisterWidgetActions } from '~/widgets/widgetActions'
import { useWidgetCapture } from '~/composables/widgets/useWidgetCapture'
import { useWidgetRerender } from '~/composables/widgets/useWidgetRerender'
import { sameEmbeddedMedia, type EmbeddedMedia } from '~/widgets/embedMedia'
import { assetFiles, findAsset, type AssetPointer } from '~/widgets/assets'
import { commitAssetChange } from '~/widgets/assetCommit'
import { setFileDropTarget } from '~/files/dropTargets'
import { ownsAsset } from '~/files/ownership'
import type { ForwardedShortcutKey } from '~/composables/shortcuts/useAppShortcuts'

const props = defineProps<{
  /** The entry module's source. Kept as the primary input because every caller already
   *  has it and a single-file widget is still the norm; `files` supersedes it when the
   *  widget actually has a tree. */
  code: string
  /** The widget's full source tree, when the caller has the version to hand. Absent
   *  callers degrade to a one-file repo built from `code`, which is exactly what a
   *  pre-repo widget is. */
  files?: WidgetFile[]
  widgetId: string
  zoom?: number
  paused?: boolean
  /**
   * Mounted AHEAD of being seen (the vertical feed's next slides): its data stays live —
   * first fetches, subscriptions, room — so it is already filled in when it lands, but
   * the frame parks its animation frames, slows its repeating timers to once a second,
   * keeps quiet and does not scroll the page (the sandbox's 'frame:hold'). Dropping it shows the widget without
   * the pause/resume round trip, so nothing is fetched twice. With `paused` too (a host
   * saving the reader's data) the data waits as well and the frame stays held.
   */
  held?: boolean
  /** Published lineage id, for hosts whose widgetId is synthetic (marketplace /
   *  community previews) — lets ctx.room find the live room without a record. */
  lineageId?: string | null
  /** The ctx.scores board key, when the host already resolved it (the mobile
   *  embed page reads it off the head). See ~/widgets/scores. */
  scoresGameKey?: string | null
  /** Display title for the consent/approval modals ctx.room/ctx.wallet raise. */
  title?: string
  /**
   * Feed-preview mode for ctx.embed: the widget's embed calls still resolve
   * (its code proceeds normally), but the host renders a static placeholder
   * card instead of the real media/web overlay. A mosaic tile that mounted a
   * full external page (a live-TV site, a YouTube player) per preview is what
   * used to saturate the page — third-party scripts, ads and video for a
   * non-interactive tile.
   */
  embedsInert?: boolean
  /** Running someone else's screen for a room spectator (0212): market reads only, none of
   *  the viewer's connections, AI, wallet or storage (see ~/widgets/bridge/spectatorGate). */
  spectator?: boolean
  /** Published demo snapshot (market candles only) replayed when a history
   *  request fails — preview surfaces stay alive for readers without the
   *  author's connectors. */
  demoData?: import('~/widgets/demoData').WidgetDemoData | null
  /** Mobile private embed bootstrap: initial persisted ctx.state payload. */
  initialState?: Record<string, unknown> | null
  /** Mobile private embed bootstrap: initial durable ctx.store rows. */
  initialStoreItems?: WidgetDataItem[] | null
  mobilePersistenceSeed?: MobilePersistenceSeed | null
  mobileSharedSnapshot?: import('~/widgets/dataCollab/contracts').DataSessionInfo | null
  mobileModuleImports?: Record<string, string> | null
  /** Short-lived access token used only by the mobile embed store/state endpoints. */
  mobileAuthToken?: string | null
  mobileDataSession?: import('~/widgets/dataCollab/mobile').MobileDataSession | null
  /** See mobileWriteGate in useWidgetBridge. */
  writeGate?: Promise<void> | null
  /** See lineageOwned in useWidgetBridge. */
  lineageOwned?: boolean
  /** Mobile embeds should fill the viewer instead of preserving dashboard-card height. */
  fillViewport?: boolean
  /**
   * The widget's own last rendered still, shown while this runtime is queued and
   * booting so the box looks like itself instead of like an empty rectangle.
   *
   * Supplied by the HOST, never read here: the hosts whose widgetId is synthetic (a
   * community or marketplace preview) have their own source for it, and the thumbnail
   * stage must never have one at all — it exists to photograph a fresh render.
   * Optional, and with none the boot overlay behaves exactly as it always has.
   */
  poster?: string | null
  /** The owner's own dashboard: the widget's FILES may be edited and added here (the File
   *  widget's Edit, ctx.files.pick/save). Every other host — previews, thumbnails, public
   *  pages, mobile — leaves it off, and a synthetic preview id can never be written to. */
  filesWritable?: boolean
  /** Metrics sampling for the Stats tab: 'bg' (default) pulls a perf probe every
   *  5s so history accumulates while the widget runs on the canvas, 'live' every
   *  1s (the Stats tab's preview), 'off' for thumbnail/community/share mounts —
   *  ephemeral hosts whose synthetic widget ids would pollute the history. */
  stats?: 'off' | 'bg' | 'live'
}>()

const sharedDataNotices = useWidgetDataNotices()
const sharedDataRevoked = computed(() => sharedDataNotices.value[props.widgetId] === 'revoked')

// Right-clicks land inside the sandboxed iframe document, so they can't reach
// the host's DOM. The iframe forwards them and we re-emit in viewport
// coordinates for WidgetBox to open its context menu. The iframe also forwards
// its console output / runtime errors so the host can show them in a log view.
const emit = defineEmits<{
  contextmenu: [{ x: number; y: number }]
  focus: []
  shortcutKey: [ForwardedShortcutKey]
  log: [WidgetLogEntry]
  backendMissing: []
  // A link inside the widget was clicked. Emitted unconditionally — an emit with
  // no listener is a no-op, so preview/public/thumbnail hosts keep today's
  // behaviour (links inert) without needing to know this exists.
  openSite: [SiteOpenRequest]
  /** The cover came down: the widget itself is what's on screen now. */
  revealed: []
}>()

const { ensureLoaded, useSource } = useConnections()
// A mobile embed has no cookie session, so its connections come from the
// worker, scoped to this widget (~/connections/mobileConnections). Set before
// the first load: the boot plugins may already have listed an empty local
// store, and useSource retires that.
const mobileToken = ref(props.mobileAuthToken ?? null)
watch(() => props.mobileAuthToken, (token) => { mobileToken.value = token ?? null })
if (props.mobileAuthToken) useSource(mobileConnectionsSource(props.widgetId, () => mobileToken.value ?? ''))
onMounted(ensureLoaded)

const colorMode = useColorMode()
const diagnosticDark = ref<boolean | null>(null)
const dark = computed(() => diagnosticDark.value ?? colorMode.value === 'dark')

// Tint the widget palette from the active appearance theme. The precedence rules
// live in widgetColorsFor (~/widgets/theme) so the running widget and the theme
// editor's preview stage can't drift apart.
const { activeTheme, effectivePrefs } = useAppearance()
const theme = computed<WidgetTheme>(() => {
  const p = effectivePrefs.value
  const font = SANS_FONTS[p.fonts.sans]
  return {
    dark: dark.value,
    colors: widgetColorsFor(activeTheme.value, dark.value),
    // ponytail: by family NAME only — the app's webfont files are served from an origin the
    // sandbox's font-src refuses, so this applies when the font is installed locally and
    // falls back to the system stack otherwise. Inline @font-face from gstatic if it matters.
    font: font && p.fonts.sans !== 'default' ? `'${font.label}', ui-sans-serif, system-ui, sans-serif` : undefined,
    radius: RADII[p.radius],
    skeleton: p.skeletonMotion
  }
})

const iframeEl = ref<HTMLIFrameElement | null>(null)
const embeddedMedia = ref<EmbeddedMedia | null>(null)

// Publish it: with an embed up, the sandbox document underneath is hidden and
// blank, so a thumbnail capture of this widget photographs nothing. The panel and
// the capture pipeline both read this to show (or skip) the right thing.
const { setWidgetEmbed } = useWidgetEmbeds()

function setEmbeddedMedia(media: EmbeddedMedia | null) {
  if (sameEmbeddedMedia(embeddedMedia.value, media)) return
  embeddedMedia.value = media
  setWidgetEmbed(props.widgetId, media)
}

// Structural rebuild key: a fresh iframe document is created only when the code or
// the light/dark mode changes. Theme COLORS are intentionally NOT in the key —
// they're pushed into the live iframe (see the watcher below), so a recolor no
// longer tears down + re-imports + re-subscribes every widget. Light/dark stays
// structural so a mode toggle re-skins even widgets that don't subscribe to theme
// changes; the bridge reads the live `theme` on init, so a rebuild carries it.
//
// The rerender rev rides along so the header's "rerender" button can force the
// same rebuild WITHOUT the code changing (a stuck stream / a throwing render).
const rerender = useWidgetRerender()
// One accessor for "the widget's source", so the frame key, the bridge and the demo
// recorder can never disagree about what is running.
const files = computed<WidgetFile[]>(() =>
  props.files?.length ? props.files : versionFiles({ code: props.code })
)
// The light/dark mode THIS document was built for — not the app's current one. They part
// ways on purpose: when the OS flips a 'system' preference underneath a running app (sunset
// auto-dark, twice a day for anyone who uses it) the frame is NOT rebuilt; the new palette
// reaches it live like any recolour (see the watchers by `mounted`). Deriving the key from
// `dark` itself destroyed and rebuilt every widget on the workspace in one tick, outside the
// render queue, and read as the app reloading itself.
const frameDark = ref(dark.value)
const frameKey = computed(() => `${props.widgetId}:${buildFrameKey(files.value, frameDark.value)}:${rerender.rev(props.widgetId)}`)
// The document the iframe boots. Carries preload hints for the widget's CDN libraries so they
// start downloading while the host handshake is still in flight (see withModulePreloads).
// Prepared native graphs must wait for init's import map: an earlier CDN preload
// resolves those modules first and prevents the cached mappings from taking effect.
// The entry module rides along so a widget that declares `// nexow:mobile-ready` skips the
// mobile embed's rescue stylesheet (see isMobileReady) — also a pure function of the code.
const srcdoc = computed(() => sandboxSrcdoc({
  fillRootChild: !!props.fillViewport,
  entryCode: files.value.find((f) => f.path === ENTRY_PATH)?.code ?? props.code,
  preloads: Object.keys(props.mobileModuleImports ?? {}).length ? [] : cdnPreloadUrls(files.value)
}))

// Its own origin on the sandbox host (shared HTTP cache, external cacheable bridge) when that
// is on and reachable; null = the srcdoc above. The mobile embed and prepared native graphs
// keep srcdoc: they depend on the per-document preload/rescue-stylesheet edits it carries.
const remote = computed(() => remoteFrame(props.widgetId, {
  allow: !props.fillViewport && !Object.keys(props.mobileModuleImports ?? {}).length
}))

// Interior zoom: scale the iframe from its top-left and shrink its element to
// 1/zoom of the container so it still exactly fills the body after scaling — the
// inner document lays out at the smaller logical size, then is magnified (zoom in)
// or laid out larger then shrunk (zoom out). Absolute-positioned while zoomed so
// the over/under-sized element never disturbs the body's layout; the outer shell
// clips the overflow. At 1× we keep the plain flow layout (no regression).
const zoomStyle = computed(() => {
  const z = props.zoom ?? 1
  if (z === 1) return undefined
  const pct = `${100 / z}%`
  return {
    position: 'absolute',
    top: '0',
    left: '0',
    width: pct,
    height: pct,
    transform: `scale(${z})`,
    transformOrigin: 'top left'
  } as const
})

// A sandbox boots in two beats that both paint NOTHING: the document loads and
// handshakes, then the widget module is imported and its render() runs. Cover that
// gap with the loader the user picked for the boot splash, and take it down when the
// sandbox says the widget is on screen ('boot:done' → onBooted).
const BOOT_LOADER_DELAY_MS = 140
const BOOT_LOADER_MAX_MS = 10_000
const bootLoader = ref(false)
let bootDelayTimer: ReturnType<typeof setTimeout> | null = null
let bootMaxTimer: ReturnType<typeof setTimeout> | null = null

function clearBootTimers() {
  if (bootDelayTimer) { clearTimeout(bootDelayTimer); bootDelayTimer = null }
  if (bootMaxTimer) { clearTimeout(bootMaxTimer); bootMaxTimer = null }
}

function startBootLoader(opts?: { immediate?: boolean }) {
  clearBootTimers()
  if (opts?.immediate) {
    // Already covered (this runtime waited its turn in the render queue): dropping
    // the loader for the delay window and putting it straight back would flash.
    bootLoader.value = true
  } else {
    // A widget that paints within a frame or two would otherwise flash a loader that
    // is gone before it can be read as one.
    bootDelayTimer = setTimeout(() => { bootDelayTimer = null; bootLoader.value = true }, BOOT_LOADER_DELAY_MS)
  }
  // A document that never reports back (a boot hung on a top-level await, a message
  // lost to a frame swap) must not leave the widget behind a loader forever — nor
  // behind a stale picture of itself, which is worse: no loader, no error, and nothing
  // to say the widget is dead. So the give-up takes the poster down too.
  bootMaxTimer = setTimeout(() => { bootMaxTimer = null; reveal() }, BOOT_LOADER_MAX_MS)
}

function endBootLoader() {
  clearBootTimers()
  bootLoader.value = false
}

// ---- the boot poster --------------------------------------------------------
//
// `covering` is this runtime's one-way latch: true from the first frame until it hands
// over to the live widget, and never true again. That is what makes the poster a
// property of THE FIRST BOOT rather than of every blank moment — a frameKey rebuild (an
// edit, a rerender, a light/dark flip) is asking "what does it look like NOW", and a
// still captured under the old code or the old theme is the wrong answer to that.
// It is also why a preview that arrives late can never drop itself over a widget that
// is already running: by then the latch is closed.
const covering = ref(true)

/** There is a still to stand in for this widget. Deliberately NOT gated on `covering`,
 *  so the image stays in the DOM through the fade instead of vanishing the instant the
 *  hand-over starts. Parked widgets (their screen is off-view) get none: nobody is
 *  looking, and one decoded bitmap per widget per screen is the cost of pretending
 *  otherwise. */
const hasPoster = computed(() => !!props.poster && !props.paused && !props.held && !embeddedMedia.value)
/** ...and we are still standing in for it. */
const posterUp = computed(() => hasPoster.value && covering.value)

/**
 * The still actually on screen, LATCHED.
 *
 * It has to outlive `covering` by exactly one transition: dropping the image the
 * instant the hand-over begins would fade a bare loader over the widget instead of
 * dissolving the picture into it. And it must not outlive the DOCUMENT: cleared on a
 * frameKey rebuild, so an edit, a rerender or a light/dark flip re-boots behind the
 * plain loader rather than behind a still of the code (or the theme) it just left.
 */
const shownPoster = ref<string | null>(null)
watchEffect(() => {
  if (posterUp.value) shownPoster.value = props.poster ?? null
})
/** What the cover actually paints. The latch keeps the image alive through the fade
 *  (`!covering`), while `hasPoster` still governs while we are covering — so a widget
 *  parked mid-boot gives its decoded still back instead of holding one for a screen
 *  nobody is looking at. */
const paintedPoster = computed(() => (hasPoster.value || !covering.value ? shownPoster.value : null))
/**
 * The cover is up. With no poster this reduces to exactly the condition this overlay
 * has always had — which is the point: a widget with nothing to show behaves as it did
 * before this existed, loader delay included.
 *
 * With one, `posterUp` holds it up from the very first frame, so the loader is on top
 * of the image for the whole window rather than arriving 140ms into it.
 */
const covered = computed(() => (posterUp.value || bootLoader.value || !mounted.value) && !embeddedMedia.value)

// HANDING OVER ON DATA, NOT ON PAINT.
//
// 'boot:done' means render() returned. For a widget that draws from a feed that is the
// EMPTY chart — the fetch it kicked off is still in flight. Meanwhile the still we are
// showing was captured after an explicit settle precisely so its data had landed. Fade
// on 'boot:done' and the box dissolves from a full-looking widget into a blank one and
// pops its numbers in a second later, which reads as a regression caused by the poster.
//
// So the hand-over waits for both halves: the sandbox has painted AND, if it asked the
// host for anything to draw, it has been given some (see the bridge's `awaitingContent`).
// Both are bounded — a feed that never answers must not leave a stale picture up.
/** How long a painted widget may keep the still up while its first data is in flight. */
const POSTER_CONTENT_MS = 900
/** After the sandbox reports it painted, how long to wait before concluding it is not
 *  going to ask for anything. A widget that fetches inside render() has already asked;
 *  one that kicks its fetch off after render returns needs its message to land first. */
const POSTER_ASK_MS = 60
/** One beat after the data lands for the widget to actually draw it. */
const POSTER_PAINT_MS = 90

let booted = false
let askTimer: ReturnType<typeof setTimeout> | null = null
let contentTimer: ReturnType<typeof setTimeout> | null = null
let handoverTimer: ReturnType<typeof setTimeout> | null = null

function clearHandoverTimers() {
  if (askTimer) { clearTimeout(askTimer); askTimer = null }
  if (contentTimer) { clearTimeout(contentTimer); contentTimer = null }
  if (handoverTimer) { clearTimeout(handoverTimer); handoverTimer = null }
}

/** Take the cover down. The one place `covering` is ever cleared. */
function reveal() {
  clearHandoverTimers()
  covering.value = false
  emit('revealed')
  endBootLoader()
  // ...and the one place the boot splash learns this box is done. Deliberately here
  // rather than on 'boot:done': the hand-over already waits for the widget's first
  // DATA (see above), and "the loading screen ended and the chart is empty" is the
  // exact complaint holding the splash is meant to answer.
  settleBootGate?.()
  settleBootGate = null
}

/** Hand over once the widget has painted AND has whatever it was waiting for. Safe to
 *  call from either side — whichever lands last is the one that goes through. */
function maybeHandOver() {
  if (!booted || !covering.value || handoverTimer) return
  if (bridge.awaitingContent()) return
  handoverTimer = setTimeout(reveal, POSTER_PAINT_MS)
}

// ---- the render queue -------------------------------------------------------
//
// Building this iframe is one of the most expensive things the app does — a document,
// a JS realm, the widget's imports, its first render — and a screen mounts a lot of
// them at once. `mounted` is this runtime's turn: until the shared queue grants it, the
// box shows the same boot loader a booting sandbox shows, and the browser is left free
// to finish the widgets ahead of it (see ~/widgets/mountQueue).
//
// Gated here rather than in the canvas host so EVERY host gets it — the marketplace
// mosaic, a public post's feed and the thumbnail stage mount runtimes too, and those
// are exactly the surfaces that mount a dozen at a time.
const mounted = ref(false)
let cancelMountSlot: (() => void) | null = null

// Paused (its screen is off-view) means nobody is looking at this one yet: it queues
// behind the widgets on the screen that is actually up.
//
// Among the widgets of the screen that IS up, the ones the user can actually see go first, in
// reading order (top, then left), and anything scrolled or laid out beyond the viewport goes
// after them — so the cascade fills in the way an eye reads the page instead of in
// whatever order the store happened to list the widgets.
//
// The queue asks every waiter for its priority on every comparison of a grant. One layout
// read per comparison would stall the boot this queue exists to spread out, so a reading
// is reused until the current turn ends. The next grant measures again: this instance
// stays mounted while its box reflows, the page scrolls, or Nuxt reuses it, and the
// cascade has to follow the rect it has then.
const rootEl = ref<HTMLElement | null>(null)
let _geometryPriority: number | null = null
let _geometryEl: HTMLElement | null = null
let _geometryGen = 0
/** Behind every measured on-screen widget, ahead of a paused one. An element that
 *  is not in the document yet must not sort as 0 — that is the front of the queue. */
const GEOMETRY_UNMEASURED = 100_000
function geometryPriority(): number {
  const el = rootEl.value
  // Same element as the reading cached for this turn. A different node (the box
  // was recreated) or a cleared cache always measures again — a microtask from
  // an earlier call only drops the reading it took, and only if nothing has
  // measured since.
  if (_geometryPriority != null && el && el === _geometryEl) return _geometryPriority
  if (!el || typeof window === 'undefined') return GEOMETRY_UNMEASURED
  const r = el.getBoundingClientRect()
  const inView = r.bottom > 0 && r.right > 0 && r.top < window.innerHeight && r.left < window.innerWidth
  // Row-major reading order. Tops within the same 100px band are one row, so a
  // slightly ragged row still reads left to right; left is banded the same way.
  // A row is 1000 column-slots wide (wider than any viewport), so the next row
  // always sorts after this one. In-view scores stay under the off-screen base,
  // and that base stays under the paused priority (1_000_000).
  const BAND = 100
  const row = Math.floor(Math.max(0, r.top) / BAND)
  const col = Math.floor(Math.max(0, r.left) / BAND)
  const reading = Math.min(row * 1_000 + col, 99_999)
  const gen = ++_geometryGen
  _geometryEl = el
  _geometryPriority = (inView ? 0 : GEOMETRY_UNMEASURED) + reading
  queueMicrotask(() => {
    if (_geometryGen === gen) {
      _geometryPriority = null
      _geometryEl = null
    }
  })
  return _geometryPriority
}
const mountPriority = () => (props.paused || props.held ? 1_000_000 : geometryPriority())

/** While the boot splash is still up, this box is one of the things it is waiting for
 *  (see ~/widgets/bootGate). Null for a parked widget — its screen is off-view, so
 *  nobody is waiting on it — and for every mount after the boot, when the gate is
 *  closed and tracking is inert. */
let settleBootGate: (() => void) | null = null

onMounted(() => {
  // Register BEFORE asking for a mount slot: a widget queued behind two others is
  // precisely the one the splash must keep waiting for, and it has no runtime to
  // report with until its turn comes.
  if (!props.paused && !props.held) settleBootGate = trackBootWidget()
  // `requestWidgetMount` grants synchronously when the queue has room, which is the
  // common case (a screen with a couple of widgets) — that path must behave exactly as
  // it did before the queue existed, loader delay included.
  let immediate = false
  cancelMountSlot = requestWidgetMount(props.widgetId, () => {
    mounted.value = true
    // The loader covers the gap between the element appearing and the widget's first
    // paint — starting it before the turn comes would burn its 10s cap on the wait.
    startBootLoader({ immediate })
  }, mountPriority)
  immediate = true
})

/** The sandbox says it has painted. */
function onSandboxBooted() {
  booted = true
  // Give the mount slot back IMMEDIATELY, before any hand-over beat: the widgets queued
  // behind this one are waiting on the expensive part being over, and that is now. A
  // poster's dissolve is a visual nicety and must never park the render queue.
  settleWidgetMount(props.widgetId)
  if (!posterUp.value) {
    // Nothing is standing in for the widget, so there is nothing to hand over from —
    // the loader comes down on paint, exactly as it always has.
    reveal()
    return
  }
  contentTimer = setTimeout(reveal, POSTER_CONTENT_MS)
  askTimer = setTimeout(() => { askTimer = null; maybeHandOver() }, POSTER_ASK_MS)
}

// Bridge owns the postMessage protocol (data requests, subscriptions, the ready
// handshake). We hand it accessors for the live iframe/code/theme and wire its
// callbacks straight to our emits.
const persistenceState = ref<PersistenceSnapshot>({ status: 'saving' })
const persistenceBusy = ref(false)
const confirmRemoteState = ref(false)
const nativePersistence = ref(false)
onMounted(() => { nativePersistence.value = hasNativePersistence() })
const persistenceI18n = useI18n({ useScope: 'global' })
const bridge = useWidgetBridge({
  iframe: () => iframeEl.value,
  widgetId: () => props.widgetId,
  files: () => files.value,
  theme: () => theme.value,
  onContextMenu: (p) => emit('contextmenu', p),
  onOpenSite: (p) => emit('openSite', p),
  onFocus: () => emit('focus'),
  onShortcutKey: (e) => emit('shortcutKey', e),
  onLog: (e) => emit('log', e),
  onBackendMissing: () => emit('backendMissing'),
  onEmbed: setEmbeddedMedia,
  onBooted: onSandboxBooted,
  onContent: maybeHandOver,
  lineageId: () => props.lineageId ?? null,
  scoresGameKey: () => props.scoresGameKey ?? null,
  title: () => props.title ?? '',
  inertEmbeds: () => !!props.embedsInert,
  demoData: () => props.demoData ?? null,
  initialState: () => props.initialState ?? null,
  initialStoreItems: () => props.initialStoreItems ?? null,
  mobilePersistenceSeed: () => props.mobilePersistenceSeed ?? null,
  mobileSharedSnapshot: () => props.mobileSharedSnapshot ?? null,
  mobileModuleImports: () => props.mobileModuleImports ?? null,
  onPersistenceChange: snapshot => { persistenceState.value = snapshot },
  mobileAuthToken: () => mobileToken.value,
  mobileDataSession: () => props.mobileDataSession ?? null,
  mobileWriteGate: () => props.writeGate ?? null,
  lineageOwned: () => props.lineageOwned === true,
  spectator: () => props.spectator === true,
  // Synthetic-id hosts run with stats="off"; their calls belong to nobody's Stats tab.
  reportActivity: () => (props.stats ?? 'bg') !== 'off',
  filesWritable: () => !!props.filesWritable && !props.mobileAuthToken && !props.embedsInert,
  onOpenFile: (path, edit) => { openFile.value = { path, edit } },
  onFilesDropTarget: (on) => setFileDropTarget(props.widgetId, on ? (list) => bridge.dropFiles(list) : null)
})

// ctx.files.onChange: a save, an upload or a removal lands as a new version whose tree
// reaches here — tell the frame (pointers are not in the frame key, so it is NOT remounted).
watch(
  () => assetFiles(files.value).map((a) => `${a.path}:${a.pointer.sha256}`).join('|'),
  (next, prev) => {
    if (prev !== undefined && next !== prev) bridge.postFilesChanged()
  }
)

// ctx.files.open: the host's full-screen viewer over the whole app.
const openFile = ref<{ path: string; edit: boolean } | null>(null)
const openAsset = computed(() => (openFile.value ? findAsset(files.value, openFile.value.path) : null))
async function commitOpenFile(next: AssetPointer): Promise<string | null> {
  const a = openAsset.value
  if (!a) return null
  return (await commitAssetChange(props.widgetId, { put: [{ path: a.path, pointer: next }] })).error
}
// Only a top-level embed exposes the native lifecycle API. The generated
// sandbox cannot read its parent: it retains its opaque origin.
let removeMobileRuntime: (() => void) | null = null
onMounted(() => {
  if (!props.fillViewport || window.parent !== window || !location.pathname.startsWith('/embed/')) return
  removeMobileRuntime = installMobileRuntime(window, {
    probe: () => bridge.perfProbe({ audit: true }),
    flush: () => bridge.flushPending(),
    checkpoint: () => bridge.checkpoint(),
    persistence: async () => {
      const { durable: _durable, ...snapshot } = await bridge.checkpoint()
      return snapshot
    },
    retryPersistence: async () => {
      await bridge.retryPersistence()
      rerender.rerender(props.widgetId)
    },
    resolvePersistence: async choice => {
      await bridge.resolvePersistence(choice)
      rerender.rerender(props.widgetId)
    },
    pause: () => bridge.pauseData(),
    resume: () => { if (!props.paused) bridge.resumeData() },
    session: (token) => {
      // Public/shared viewers use synthetic ids and local state. Supplying an
      // owner's token must never switch them onto private widget endpoints.
      if (props.mobileAuthToken != null || props.mobilePersistenceSeed || props.mobileDataSession) mobileToken.value = token
    },
  })
})

async function recoverSavedWidget(choice?: 'local' | 'remote') {
  if (persistenceBusy.value) return
  persistenceBusy.value = true
  try {
    if (choice) await bridge.resolvePersistence(choice)
    else await bridge.retryPersistence()
    confirmRemoteState.value = false
    rerender.rerender(props.widgetId)
  } catch (error) {
    persistenceState.value = { status: 'error', message: error instanceof Error ? error.message : 'Saved widget data could not be restored.' }
  } finally { persistenceBusy.value = false }
}

// Route this iframe's messages through the shared host dispatcher (one window
// listener for all widgets/links) instead of adding a per-instance listener.
let unregisterMsg: (() => void) | null = null
if (import.meta.client) {
  unregisterMsg = registerFrameHandler({
    matches: (w) => w === iframeEl.value?.contentWindow,
    origin: () => frameOrigin(iframeEl.value),
    handle: bridge.onMessage
  })
}

// Register a capture fn for the "Download image" action. Only this sandboxed
// context can rasterize the widget's DOM, so we hand the host a thunk that asks
// the iframe over the bridge. pixelRatio bakes in devicePixelRatio × the current
// zoom so the PNG matches the on-screen (zoomed) appearance; the host composites
// these for groups/mosaics using the members' live rects.
const capture = useWidgetCapture()
const actionEntry = {request: (action?: string, input?: unknown, signal?: AbortSignal) => bridge.actionRequest(action,input,signal)}
const captureEntry = {
  capture: (opts?: { backgroundColor?: string; pixelRatio?: number }) =>
    bridge.capture({
      // A caller-supplied pixelRatio wins (thumbnails ask for a small raster);
      // otherwise match the on-screen appearance (devicePixelRatio × zoom).
      pixelRatio: opts?.pixelRatio ?? (import.meta.client ? window.devicePixelRatio || 1 : 1) * (props.zoom ?? 1),
      backgroundColor: opts?.backgroundColor
    }),
  iframe: () => iframeEl.value,
  // The palette this widget's code was actually handed, so a preview is captured on
  // the colour the widget is really sitting on rather than on `document.body` (which
  // this app never paints, and which therefore always read as white).
  background: () => theme.value.colors.background
}
// Registered when the runtime is actually GRANTED its turn, not when the component
// mounts: `isCapturable` is what the thumbnail pipeline waits on, and a widget still
// queued has no iframe to rasterize — announcing it as capturable made the backfill
// fire against a null contentWindow, burn its one retry and store nothing.
watch(mounted, (on) => { if (on) { capture.register(props.widgetId, captureEntry); registerWidgetActions(props.widgetId, actionEntry) } })
watch(
  () => props.widgetId,
  (id, old) => {
    // A reused instance stays mounted under the new widget id. Drop the reading
    // before anything asks again, and bump the generation so the microtask from
    // the previous measurement cannot clear the new one.
    _geometryPriority = null
    _geometryEl = null
    _geometryGen++
    unregisterWidgetActions(old, actionEntry)
    capture.unregister(old, captureEntry)
    if (mounted.value) { capture.register(id, captureEntry); registerWidgetActions(id, actionEntry) }
    // The embed belongs to the widget, not to this component instance.
    setWidgetEmbed(old, null)
    setWidgetEmbed(id, embeddedMedia.value)
  }
)

// Push theme COLOR changes into the live iframe (delivered to ctx.onThemeChange)
// rather than rebuilding it. A picker drag streams intermediate values, so
// debounce to the settled color.
let themeTimer: ReturnType<typeof setTimeout> | null = null
watch(theme, () => {
  if (themeTimer) clearTimeout(themeTimer)
  themeTimer = setTimeout(() => { themeTimer = null; bridge.postTheme() }, 150)
})
// Light/dark. A mode the USER CHOSE (Appearance, the shortcut, another device's setting)
// still rebuilds the document, so even a widget that never subscribes to theme changes
// is re-skinned and the result is unmistakable. What does NOT rebuild it is the OS
// flipping a 'system' preference on its own: that is not an action, the app does not
// know when it will happen, and answering it by tearing down every widget at once is
// the "it just reloaded by itself" bug. The frame keeps running; `theme.colors` changes
// with `dark`, so the colour watcher above pushes a theme:update (ctx.theme is updated
// in place and ctx.onThemeChange fires) exactly as it does for a recolour.
//
// "Chosen" = the preference moved in the same turn as the mode, or the preference is a
// fixed light/dark (the mode can only move because someone moved it). The OS listener
// only ever fires under 'system', and it does not touch the preference.
//
// Colour-mode applies a preference write from its own pre-flush watcher, which sets
// `value` in a later job than the write. A wall-clock window around a sync timestamp
// misfires across that gap: the dark watcher used to run on the default (async) flush,
// so an OS flip queued just before a preference write — or a preference write whose
// resolved mode landed in a later flush — was classified as the other kind. The mark
// is set synchronously with the preference and consumed by a sync dark watcher, which
// runs inside that pre flush, before the post flush drops a mark the mode never followed
// (system → light while the OS is already light). A leftover mark would bless the next
// OS flip as a choice and rebuild every widget.
let choicePending = false
watch(() => colorMode.preference, () => { choicePending = true }, { flush: 'sync' })
watch(dark, (now) => {
  // The validation stage recolours the existing document; never boot code twice.
  if (diagnosticDark.value !== null) return
  const chosen = colorMode.preference !== 'system' || choicePending
  choicePending = false
  // Before the first grant there is no document to destroy, so just follow.
  if (chosen || !mounted.value) frameDark.value = now
}, { flush: 'sync' })
watch(() => colorMode.preference, () => { choicePending = false }, { flush: 'post' })
// Any OTHER rebuild (an edit, a rerender) boots the document in the CURRENT mode — its
// init message carries the live theme — so the key's idea of the mode has to follow, or
// a later choice could compute an unchanged key for a frame built in the other mode.
// Sync, so it lands before frameKey is read again. Keyed on the code's HASH, not on
// `files` itself: that computed hands back a new array whenever a parent re-derives it, with
// identical content and no rebuild coming, and following `dark` then would turn an OS flip
// into the very rebuild this exists to avoid.
watch(
  [() => buildFrameKey(files.value, false), () => rerender.rev(props.widgetId)],
  () => { frameDark.value = dark.value },
  { flush: 'sync' }
)
// Only a real rebuild retires a pending colour push (the fresh document's init already
// carries the current theme); an OS flip is exactly the case that needs it to go out.
watch(frameDark, () => { if (themeTimer) { clearTimeout(themeTimer); themeTimer = null } })

// When the iframe is recreated (key change), Vue swaps the element — clear the
// old document's host subscriptions; the new document re-handshakes via 'ready'.
watch(frameKey, () => {
  setEmbeddedMedia(null)
  bridge.clearSubs()
  // A rebuild is another boot: the replacement document is blank until it paints, and
  // it has asked for nothing yet.
  // Not re-queued — a rebuild is either the user's own edit or a theme flip on a
  // widget already on screen, and making either wait behind a queue would read as the
  // app ignoring them. The grant is sticky for the life of this runtime.
  booted = false
  clearHandoverTimers()
  // A rebuild AFTER the hand-over is asking "what does it look like now", and the
  // still that covered the first boot is not a picture of what is about to appear.
  // A rebuild DURING it (the code doc landing late, colour mode resolving) has nothing
  // to contradict yet — the widget has still never shown itself, so the still stays.
  if (!covering.value) shownPoster.value = null
  if (mounted.value) startBootLoader()
})

// Off-screen (its screen isn't the visible one): keep the iframe mounted but pause
// its live data — the bridge drops the widget's upstream subscriptions so it stops
// polling, then re-subscribes and signals the widget to refetch on the way back in.
// `immediate` so a widget that mounts off-screen never opens a stream to begin with.
watch(
  () => props.paused,
  (paused) => {
    if (paused) bridge.pauseData()
    else bridge.resumeData()
  },
  { immediate: true }
)
// Held (mounted ahead of being seen): the data above stays live, only the frame waits.
// Immediate for the same reason — a widget mounted held must never animate or sound.
watch(
  () => !!props.held,
  (held) => bridge.holdFrame(held),
  { immediate: true }
)

// Browser/PWA lifecycle. Native embeds wait for Flutter to supply fresh auth.
const browserRecoveryError = ref(false)
const nexowHome = ref('https://x.nexow.ai/widgets')
onMounted(() => { nexowHome.value = `${mainAppOrigin(location.origin)}/widgets` })
let browserRecovery: Promise<void> | null = null
let runtimeDisposed = false
function isNativeEmbed(): boolean {
  return !!props.fillViewport && location.pathname.startsWith('/embed/')
}
async function recoverBrowser(): Promise<void> {
  if (runtimeDisposed || props.paused || document.hidden || isNativeEmbed()) return
  bridge.resumeData()
  const check = async () => {
    try { const p = await bridge.perfProbe({ audit: true }); return p.rendered ?? p.domNodes > 5 } catch { return false }
  }
  if (await check()) { browserRecoveryError.value = false; return }
  if (runtimeDisposed || document.hidden) return
  // At most one reconstruction per visibility event, never a retry loop.
  rerender.rerender(props.widgetId)
  await new Promise(resolve => setTimeout(resolve, 1000))
  const healthy = await check()
  if (!runtimeDisposed) browserRecoveryError.value = !healthy
}
function retryBrowser(): void {
  browserRecovery ??= recoverBrowser().catch(() => {
    if (!runtimeDisposed) browserRecoveryError.value = true
  }).finally(() => { browserRecovery = null })
}
function onRuntimeVisibility(): void {
  if (document.hidden) { bridge.pauseData(); return }
  if (isNativeEmbed()) return // Flutter supplies fresh auth before resuming data.
  if (!props.paused) bridge.resumeData()
  if (props.fillViewport) retryBrowser()
}
onMounted(() => document.addEventListener('visibilitychange', onRuntimeVisibility))

// Metrics sampler (Stats tab). Pull-mode: the sandbox only accumulates counters;
// each tick asks for a snapshot-and-reset delta. Skipped while paused — a parked
// widget would sample flat zeros a row a minute for as long as its screen stays
// off-view; the gap in the history says "not running", which is the truth.
// A failed probe (booting, wedged, mid-rebuild) is a skipped tick, not an error.
const statsStore = useWidgetStats()
let statsTimer: ReturnType<typeof setInterval> | null = null
let statsPhase: ReturnType<typeof setTimeout> | null = null
/** A stable 0..period-1 offset for a widget id — the sampler's phase. */
function phaseOffset(id: string, period: number): number {
  let h = 0
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0
  return h % period
}
function startStatsSampler() {
  if (statsTimer) { clearInterval(statsTimer); statsTimer = null }
  if (statsPhase) { clearTimeout(statsPhase); statsPhase = null }
  const mode = props.stats ?? 'bg'
  if (mode === 'off' || !import.meta.client) return
  const everyMs = mode === 'live' ? 1000 : 5000
  const tick = () => {
    // A parked widget samples nothing (the gap in the history says "not running"),
    // and neither does a backgrounded tab: every probe is a postMessage round trip
    // into a sandbox the user cannot see, and there is one of these per widget.
    if (props.paused || props.held || !mounted.value) return
    if (typeof document !== 'undefined' && document.hidden) return
    bridge.perfProbe()
      .then((probe) => statsStore.recordProbe(props.widgetId, probe))
      .catch(() => {})
  }
  // Spread the phase: N widgets started in the same tick used to probe in the same
  // tick forever after, turning background telemetry into a periodic stall that scales
  // with how many widgets are on the screen. Derived from the widget id rather than
  // rolled, so a given widget's cadence is reproducible (and testable).
  statsPhase = setTimeout(() => {
    statsPhase = null
    tick()
    statsTimer = setInterval(tick, everyMs)
  }, phaseOffset(props.widgetId, everyMs))
}
// Used only by the existing off-screen validation stage; no extra widget boot.
defineExpose({
  probe: () => bridge.perfProbe({ audit: true }),
  auditTheme: (value: boolean) => { diagnosticDark.value = value },
  auditPause: () => bridge.pauseData(),
  auditResume: () => bridge.resumeData(),
})
onMounted(startStatsSampler)
watch(() => props.stats, startStatsSampler)

onBeforeUnmount(() => {
  runtimeDisposed = true
  document.removeEventListener('visibilitychange', onRuntimeVisibility)
  removeMobileRuntime?.()
  if (statsTimer) clearInterval(statsTimer)
  if (statsPhase) clearTimeout(statsPhase)
  if (themeTimer) clearTimeout(themeTimer)
  clearHandoverTimers()
  // Give the slot back (or withdraw the request) so a widget closed mid-boot doesn't
  // hold the queue for the rest of its deadline.
  cancelMountSlot?.()
  cancelMountSlot = null
  // A box that went away is no longer something the splash can wait for.
  settleBootGate?.()
  settleBootGate = null
  clearBootTimers()
  setWidgetEmbed(props.widgetId, null)
  setFileDropTarget(props.widgetId, null)
  unregisterWidgetActions(props.widgetId, actionEntry)
  capture.unregister(props.widgetId, captureEntry)
  bridge.dispose()
  unregisterMsg?.()
})

</script>

<template>
  <div ref="rootEl" class="relative h-full w-full overflow-hidden" :class="embeddedMedia?.kind === 'phone' ? '' : 'bg-default'">
    <CollabWidgetDataNotice :widget-id="widgetId" />
    <div v-if="!nativePersistence && (persistenceState.status === 'error' || persistenceState.status === 'conflict')" class="absolute inset-x-2 top-2 z-50 rounded-lg border border-default bg-default p-3 text-sm shadow-lg" role="alert" data-testid="widget-persistence-notice">
      <p>{{ persistenceI18n.t(persistenceState.status === 'conflict' ? 'widget.persistence.conflict' : 'widget.persistence.loadFailed') }}</p>
      <p v-if="persistenceState.message" class="mt-1 text-xs text-muted">{{ persistenceState.message }}</p>
      <div v-if="confirmRemoteState" class="mt-2 flex flex-wrap items-center gap-2">
        <span>{{ persistenceI18n.t('widget.persistence.confirmRemote') }}</span>
        <button class="min-h-11 rounded-lg border border-default px-3" :disabled="persistenceBusy" @click="recoverSavedWidget('remote')">{{ persistenceI18n.t('widget.persistence.useRemote') }}</button>
        <button class="min-h-11 rounded-lg px-3" :disabled="persistenceBusy" @click="confirmRemoteState = false">{{ persistenceI18n.t('widget.persistence.cancel') }}</button>
      </div>
      <div v-else-if="persistenceState.status === 'conflict'" class="mt-2 flex flex-wrap gap-2">
        <button class="min-h-11 rounded-lg border border-default px-3" :disabled="persistenceBusy" @click="recoverSavedWidget('local')">{{ persistenceI18n.t('widget.persistence.keepLocal') }}</button>
        <button class="min-h-11 rounded-lg border border-default px-3" :disabled="persistenceBusy" @click="confirmRemoteState = true">{{ persistenceI18n.t('widget.persistence.useRemote') }}</button>
      </div>
      <button v-else class="mt-2 min-h-11 rounded-lg border border-default px-3" :disabled="persistenceBusy" @click="recoverSavedWidget()">{{ persistenceI18n.t('widget.persistence.retry') }}</button>
    </div>
    <iframe
      v-if="mounted && !sharedDataRevoked"
      :key="remote ? `${frameKey}:r` : frameKey"
      ref="iframeEl"
      :src="remote?.src"
      :srcdoc="remote ? undefined : srcdoc"
      :sandbox="remote ? remote.sandbox : 'allow-scripts'"
      class="h-full w-full border-0 bg-transparent"
      :class="embeddedMedia ? 'pointer-events-none opacity-0' : ''"
      :style="zoomStyle"
      :title="$t('widget.iframeTitle')"
    />

    <div v-if="browserRecoveryError" class="absolute inset-0 z-50 flex flex-col items-center justify-center gap-4 bg-default p-6 text-center" role="alert">
      <p>This widget stopped responding.</p>
      <button class="min-h-11 rounded-lg border border-default px-4" @click="retryBrowser">Retry</button>
      <a class="min-h-11 underline" :href="nexowHome" target="_blank" rel="noopener">Return to Nexow</a>
    </div>
    <!-- Booting — or still queued behind the widgets ahead of it: either way the box
         is blank until render() settles, so the widget's own last rendered still (when
         there is one) stands in for it, with the theme's loader on top, rather than an
         empty box. -->
    <Transition name="widget-boot">
      <WidgetsBootPoster
        v-if="covered"
        :poster="paintedPoster"
        :label="$t('widget.booting')"
        :class="paintedPoster ? 'widget-boot--poster' : ''"
      />
    </Transition>

    <!-- One of the widget's own files (ctx.embed.file): the host's viewer/editor, reading
         the pointer from the live tree so a saved edit swaps in without a remount. -->
    <LazyFilesFileEmbed
      v-if="embeddedMedia && embeddedMedia.kind === 'file' && !embedsInert"
      :widget-id="widgetId"
      :files="files"
      :path="embeddedMedia.path"
      :writable="!!filesWritable && !mobileAuthToken"
    />
    <!-- A cloud phone is its own overlay: the device player, not an iframe. -->
    <LazyPhonesPhoneEmbed
      v-else-if="embeddedMedia && embeddedMedia.kind === 'phone' && !embedsInert"
      :phone-id="embeddedMedia.phoneId"
      :widget-id="widgetId"
      :paused="paused"
      @contextmenu="(p: { x: number; y: number }) => emit('contextmenu', p)"
    />
    <!-- A real widget's web page opens its own cloud browser when the site refuses
         to be framed, keyed by this widget id. Not for a room spectator: their
         session would run on someone else's screen. -->
    <WidgetsMediaEmbed
      v-else-if="embeddedMedia && !embedsInert"
      :media="embeddedMedia"
      :widget-id="widgetId"
      :auto-browser="!spectator"
    />
    <!-- Inert previews: a static card in place of the real embed — nothing
         third-party loads for a non-interactive feed tile. -->
    <div
      v-else-if="embeddedMedia"
      class="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/80 px-4 text-center text-white"
    >
      <UIcon
        :name="embeddedMedia.kind === 'camera' ? 'i-lucide-camera' : embeddedMedia.kind === 'pc' ? 'i-lucide-monitor' : embeddedMedia.kind === 'phone' ? 'i-lucide-smartphone' : embeddedMedia.kind === 'video' ? 'i-lucide-play-circle' : embeddedMedia.kind === 'file' ? 'i-lucide-file' : 'i-lucide-globe'"
        class="size-6 text-white/80"
      />
      <p class="max-w-full truncate text-xs font-medium text-white/80">{{ embeddedMedia.title }}</p>
    </div>
    <LazyFilesFileViewerModal
      v-if="openFile && openAsset"
      :pointer="openAsset.pointer"
      :path="openAsset.displayPath"
      :can-edit="!!filesWritable && !mobileAuthToken && ownsAsset(openAsset.pointer)"
      :start-editing="openFile.edit"
      :commit="commitOpenFile"
      @close="openFile = null"
    />
  </div>
</template>

<style scoped>
/* Fade the cover out only: it appears on a blank box (nothing to cross-fade with)
   but leaves over the widget's first paint. */
.widget-boot-leave-active {
  transition: opacity 0.18s ease-out;
}
/* A still of the widget dissolving into the widget is a hand-off, not a spinner
   blinking out — it wants long enough to read as one image becoming another. */
.widget-boot-leave-active.widget-boot--poster {
  transition: opacity 0.34s ease-out;
}
.widget-boot-leave-to {
  opacity: 0;
}

@media (prefers-reduced-motion: reduce) {
  .widget-boot-leave-active,
  .widget-boot-leave-active.widget-boot--poster {
    transition: none;
  }
}
</style>
