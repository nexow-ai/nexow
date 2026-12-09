<script setup lang="ts">
import { computed, effectScope, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { Widget } from '~/composables/widgets/useDashboards'
import type { WidgetLogEntry } from '~/widgets/db'
import { autoRepairEligible, claimAutoRepair, themeRepairFindings } from '~/widgets/autoRepair'
import { hasQueuedPrompts } from '~/widgets/chatComposerState'
import { useWidgetLogs } from '~/composables/widgets/useWidgetLogs'
import { useWidgetDeployAttempts } from '~/composables/widgets/useWidgetDeployAttempts'
import { useWidgetCode } from '~/composables/widgets/useWidgetCode'
import { useWidgetView } from '~/composables/widgets/useWidgetView'
import { useWidgetEditorTab } from '~/composables/widgets/useWidgetEditorTab'
import { useWidgetAppState } from '~/composables/widgets/useWidgetAppState'
import { useWidgetRerender } from '~/composables/widgets/useWidgetRerender'
import { isBackendNotDeployedLog } from '~/widgets/apps/bridgeReplies'
import { useWidgetGeneration } from '~/composables/codegen/useWidgetGeneration'
import { useWidgetBuildState } from '~/composables/widgets/useWidgetBuildJobs'
import { useLinkPick } from '~/composables/links/useLinkPick'
import { useWidgetFocus } from '~/composables/widgets/useWidgetFocus'
import { useSiteLaunch } from '~/composables/widgets/useSiteLaunch'
import type { SiteOpenRequest } from '~/composables/widgets/useWidgetBridge'
import { useWidgetSelection } from '~/composables/widgets/useWidgetSelection'
import { useWidgetAutoIcon } from '~/composables/widgets/useWidgetAutoIcon'
import { getWidgetRecord, setActiveVersion } from '~/widgets/db'
import { versionOrdinals } from '~/widgets/history'
import { useWidgetVersionPick } from '~/composables/widgets/useWidgetVersionPick'
import { readEmbedWidget } from '~/utils/dashboard/embedWidget'
import { readFileWidget } from '~/utils/dashboard/fileWidget'
import { readPhoneWidget } from '~/utils/dashboard/phoneWidget'
import { widgetContentKind } from '~/utils/dashboard/widgetContentKind'
import {
  useWidgetContentKinds,
  type WidgetContentEntry,
  type WidgetEditorKind
} from '~/composables/widgets/useWidgetContentKinds'
import { usePhoneWidgets } from '~/composables/phones/usePhoneWidgets'
import { useDashboards } from '~/composables/widgets/useDashboards'
import { isRecordingWidget } from '~/composables/ui-chrome/useScreenRecorder'
import { hydrateWidgetThread } from '~/composables/widgets/useWidgetThread'
import { broadcastStoreChange, onStoreChange } from '~/utils/persistence/crossTab'
import { posterFor } from '~/widgets/posters'

// The widget BODY: the agentic runtime (active generated code) or the codegen /
// version-history / logs editor. Extracted from WidgetBox so it can be hosted in
// two places — standalone inside a WidgetBox (with its own drag header), and as a
// member inside a GroupBox (tab or mosaic tile, no own header). The frame around
// it (geometry, drag, header, resize handle, context menu) lives in the host.
const props = withDefaults(
  defineProps<{
    widget: Widget
    isLocked?: boolean
    dashboardLocked?: boolean
    maximized?: boolean
    /** An explicit size for the body while its box glides (WidgetBox pins it so the
     *  iframe is resized once per glide, not once per frame). A prop, not attribute
     *  fallthrough: the dev build keeps the template's comments, which makes this
     *  component's root a fragment that fallthrough cannot reach. */
    bodyStyle?: Record<string, string>
    /** The host box's footer carries the editor tabs — the builder drops its own strip. */
    footerTabs?: boolean
  }>(),
  { isLocked: false, dashboardLocked: false, maximized: false, bodyStyle: undefined, footerTabs: false }
)

const emit = defineEmits<{
  update: [patch: Partial<Widget>]
  toggleHeader: []
  toggleLock: []
  remove: []
  requestMaximize: []
  requestFullscreen: []
  requestMinimize: []
  requestToggleTile: []
  requestToggleCollapse: []
  focus: []
  shortcutKey: [import('~/composables/shortcuts/useAppShortcuts').ForwardedShortcutKey]
  contextmenu: [{ x: number; y: number }]
  /** How many errors the running version has logged — the footer's Terminal button
   *  marks them, as the builder's own tab strip did. */
  logErrors: [count: number]
}>()

/** True only while a screen recording is pointed at THIS widget. */
const recordingHere = computed(() => isRecordingWidget(props.widget.id))

// View mode lives in shared state so the host header button / context menu and a
// Group's fan-out toggle can all drive it without prop-drilling.
const view = useWidgetView()
const editorTabs = useWidgetEditorTab()
const viewMode = computed(() => view.get(props.widget.id))

const { saveWidgetToLibrary, libraryOpen } = useWidgetLibrary()
const thumbnails = useWidgetThumbnails()
const autoIcon = useWidgetAutoIcon()
// The ghost fly (widget → Library toggle) after the first version renders.
const widgetFly = useWidgetFly()
const {
  open: republishOpen,
  hasMarketplace: republishHasMarketplace,
  hasCommunity: republishHasCommunity,
  offer: offerRepublish,
  dismiss: dismissRepublish,
  republishMarketplace,
  reshareCommunity
} = useWidgetRepublishPrompt({
  widgetId: () => props.widget.id,
  title: () => props.widget.title
})

// The active generated code lives in IndexedDB (keyed by widget id).
const code = useWidgetCode()
const activeCode = code.activeCode
// The whole tree goes to the runtime; `activeCode` (the entry alone) stays the input
// of the embed/hero checks, which by design read only index.js.
const activeFiles = code.activeFiles

// MOUNT gate: false when this widget's WORKSPACE is off-screen — render a
// placeholder instead of the heavy sandboxed iframe (SCALABILITY_FINDINGS #13). On
// reactivation the runtime mounts and restores persisted state via the bridge.
const widgetsActive = useWidgetsActive()

// DATA gate: false when this widget's SCREEN is off-screen (but its workspace is
// visible, so it stays mounted). WidgetRuntime pauses the widget's live data
// subscriptions while `paused`, so an off-screen widget keeps its DOM + state but
// stops polling — and refetches on the way back in.
const widgetVisible = useWidgetVisible()

// Locking forces the widget back to its running view, so unlocking later doesn't
// drop the user straight into the prompt editor they were in when they locked.
//
// UNlocking re-checks for a conversation. While locked, maybeRestoreConversation
// declines (the prompt panel is the editor and the template won't render it), so a
// thread another device started during that time went unseen — and nothing would ask
// again, leaving a widget that looks empty on this device forever.
watch(
  () => props.isLocked,
  (locked) => {
    if (locked && viewMode.value === 'prompt') view.set(props.widget.id, 'ui')
    if (!locked) void maybeRestoreConversation()
  }
)

// ---- Linking gestures (context-menu "Link to…" + drag from the link handle) ----
// The host's context menu calls linkPick.start(widget.id); we watch for this
// widget becoming the source with a chosen target, then open its Links tab.
const linkPick = useLinkPick()
const selection = useWidgetSelection()
const isPickSource = computed(() => linkPick.sourceId.value === props.widget.id)
const linkTargetId = ref<string | undefined>(undefined)

watch(
  () => linkPick.targetId.value,
  (tid) => {
    if (tid && isPickSource.value) {
      linkTargetId.value = tid
      view.set(props.widget.id, 'prompt')
      linkPick.reset()
    }
  }
)

// Console output / runtime errors streamed up from WidgetRuntime, buffered + each
// version's history persisted to IndexedDB.
const { logs, activeVersionId, onLog, clearLogs, flushLogs, hydrateFor } = useWidgetLogs()
watch(
  () => logs.value.reduce((n, l) => (l.level === 'error' ? n + 1 : n), 0),
  (count) => emit('logErrors', count),
  { immediate: true }
)

// RUNTIME AUTO-REPAIR. A crash in the version an AI build JUST produced fires one
// automatic chat repair turn — the runtime host is the only place that can do
// this, because a successful build flips the box to this view and unmounts the
// prompt panel (and its chat instance) right before the crash would surface.
// claimAutoRepair() is the whole entitlement: once per version, 45s window,
// versions built by an auto turn ineligible (no chains). The chat machinery is
// heavy, so it is built lazily inside a detached scope only when a claim
// succeeds, under runWithContext (a bridge log event has no Nuxt context of its
// own), and torn down when the turn settles.
// A link inside this widget was clicked. Only wired here — the canvas host — so
// the same runtime mounted on a public post, in a marketplace preview or in the
// thumbnail stage keeps links inert, with no listener and no writable canvas.
const siteLaunch = useSiteLaunch()
function onOpenSite(p: SiteOpenRequest): void {
  void siteLaunch.openFromWidget({ ...p, sourceWidgetId: props.widget.id })
}

const nuxtApp = useNuxtApp()
function handleLog(entry: WidgetLogEntry): void {
  onLog(entry)
  if (entry.level !== 'error') return
  // An error line so the builder's known-issues list reads it, but not a crash: an AI
  // repair turn cannot deploy anything, and would spend credits rewriting working code.
  if (isBackendNotDeployedLog(entry.message)) return
  const versionId = activeVersionId.value
  const message = entry.message?.trim()
  if (!versionId || !message) return
  if (!claimAutoRepair(props.widget.id, versionId)) return
  runRepairTurn((chat) => chat.autoRepair(message))
}

type WidgetChat = ReturnType<typeof import('~/composables/widgets/useWidgetChat').useWidgetChat>
function runRepairTurn(turn: (chat: WidgetChat) => Promise<void>): void {
  void nuxtApp.runWithContext(async () => {
    // Imported HERE, not at the top of the file: useWidgetChat reaches the codegen
    // client and the builder prompt, and this component is mounted once per widget on
    // the canvas — a static edge puts all of it in the boot bundle to service a repair
    // turn that most widgets never need. runWithContext already wraps this, so the
    // composable still has its Nuxt context after the await.
    const { useWidgetChat } = await import('~/composables/widgets/useWidgetChat')
    const scope = effectScope(true)
    try {
      const chat = scope.run(() => useWidgetChat(() => props.widget.id))
      if (chat) await turn(chat)
    } finally {
      scope.stop()
    }
  }).catch((err) => console.warn('[nexow] widget auto-repair turn failed', err))
}

// Off-theme check for a JUST-BUILT version, once it is on screen: the frame's render audit
// (contrast, full-bleed background) in the user's current theme. Only eligible versions are
// probed, and a finding spends the same single auto-repair claim a crash would.
const runtimeEl = ref<{ probe: () => Promise<{ lowContrast?: number; offThemeBg?: boolean }> } | null>(null)
const colorMode = useColorMode()
function onRuntimeRevealed(): void {
  const versionId = activeVersionId.value
  if (!versionId || !autoRepairEligible(props.widget.id, versionId)) return
  // Let a first data paint replace the skeleton before judging what the user sees.
  setTimeout(async () => {
    if (activeVersionId.value !== versionId || !runtimeEl.value) return
    let probe
    try { probe = await runtimeEl.value.probe() } catch { return }
    const findings = themeRepairFindings(probe, colorMode.value === 'dark')
    if (!findings.length || !claimAutoRepair(props.widget.id, versionId)) return
    runRepairTurn((chat) => chat.autoRepairTheme(findings))
  }, 1500)
}

// The "Backend not deployed" strip. Mounted for app widgets only, so a pure-UI widget
// pays nothing; the strip itself decides whether this viewer can act on it.
const appState = useWidgetAppState()
const isAppHere = computed(() => !!appState.value[props.widget.id]?.isApp)
const backendMissed = ref(false)
const { rerender } = useWidgetRerender()
// A fresh document, so the widget re-resolves its target and reads the new deployment.
function onBackendDeployed(): void {
  backendMissed.value = false
  rerender(props.widget.id)
}
// A widget boots the moment its build commits, which is before its automatic deploy has
// finished, so its first calls found no backend. When the deploy lands it starts over against
// the real one, whichever tab the user is on.
const { attempts: deployAttempts } = useWidgetDeployAttempts()
watch(() => deployAttempts.value[props.widget.id]?.state, (state, was) => {
  if (was === 'deploying' && state === 'settled') onBackendDeployed()
})

/** The widget's own last rendered still, for the boot poster. Read from the device's
 *  warm copy, which the boot primes before the app is declared ready — so it is already
 *  in memory when this box mounts, whereas the account's previews are a DEFERRED sync
 *  collection and are still on the network at this point. See ~/widgets/posters. */
const poster = computed(() => posterFor(props.widget.id) ?? null)

// TRUE once this widget's code has actually been read. Until then `activeCode` is the
// empty string, which is indistinguishable from "this widget has no code" — so a box
// with a widget in it would announce itself as empty on the way to rendering. Only
// consulted where there is a still to show instead (see the template): without one the
// hero is still the best guess, and a widget with no stored preview usually is empty.
const codeLoaded = ref(false)

async function loadCode() {
  // Persist the outgoing version's buffered logs before switching away.
  await flushLogs()
  const vid = await code.loadCode(props.widget.id)
  // The widget's own code is known HERE — before the log hydration below, which nothing
  // on screen waits for. Gating the box on that too would hold a widget with no code
  // behind its cover for an IndexedDB read it has no reason to care about.
  codeLoaded.value = true
  // Hydrate the most recent logs for this version so a refresh keeps history;
  // the running iframe appends new lines on top.
  await hydrateFor(vid)
}

// After a real code change (generate or manual save — not a plain restore),
// snapshot the widget into the library, then capture a rendered preview once the
// new code paints and attach it to BOTH the live widget (on-canvas rows) and the
// library entry (library rows). Guarded so the prompt-panel emit and the
// revision watcher (which both fire for an AI generation) don't double-capture.
let capturingPreview = false
const { ensureWidgetMeta } = useWidgetMeta()
async function refreshLibraryAndPreview() {
  if (capturingPreview) return
  capturingPreview = true
  try {
    // Fresh code → fresh discovery metadata, BEFORE the snapshot so the library
    // entry carries it. Failures fall back quietly (heuristic meta).
    await ensureWidgetMeta(props.widget.id, props.widget.title, { force: true })
    const entry = await saveWidgetToLibrary(props.widget.id, props.widget.title)
    const thumb = await thumbnails.captureThumbnailFor(props.widget.id)
    if (thumb && entry) await thumbnails.setThumbnail(entry.id, thumb)
    const flew = await maybeFlyToLibrary(thumb)
    // A re-generated thumbnail (no first-render fly) still pulses the closed Library
    // toggle so the update is noticeable without opening the panel. When the panel is
    // open the library/on-canvas row pulses instead (useWidgetThumbnails.isFresh).
    if (thumb && !flew && !libraryOpen.value) widgetFly.pulseTarget()
  } finally {
    capturingPreview = false
  }
}

// Ghost fly: on the widget's FIRST rendered version, toss its thumbnail from the
// canvas box into the Library toggle so the user sees where it was filed. Once per
// widget per session; a no-op when the library is already open, on reduced-motion,
// or when this isn't the first version (later versions just refresh the thumbnail).
// Returns whether a fly was actually scheduled.
async function maybeFlyToLibrary(thumb: string | null): Promise<boolean> {
  if (widgetFly.hasFlown(props.widget.id)) return false
  const rec = await getWidgetRecord(props.widget.id)
  const isFirstVersion = !!rec && rec.versions.length === 1
  // Mark done either way so we never re-check or fly on a later version.
  widgetFly.markFlown(props.widget.id)
  if (!isFirstVersion || !thumb || libraryOpen.value) return false
  return widgetFly.flyToLibrary({ widgetId: props.widget.id, dataUrl: thumb })
}

// After generating or restoring a version, show the result in UI mode.
async function onGenerated(opts?: { savedVersion?: boolean }) {
  await loadCode()
  view.set(props.widget.id, 'ui')
  if (opts?.savedVersion) {
    void refreshLibraryAndPreview()
    void offerRepublish()
  }
}

// After loading the code, restore a codeless widget's in-progress conversation
// (if any) so it never boots into the welcome hero mid-build.
async function loadCodeAndRestoreView() {
  codeLoaded.value = false
  try {
    await loadCode()
  } finally {
    codeLoaded.value = true
  }
  await maybeRestoreConversation()
}
onMounted(loadCodeAndRestoreView)
watch(() => props.widget.id, loadCodeAndRestoreView)

// Preview backfill: captures only ever ran after a codegen, so widgets that
// render without one — marketplace installs never edited, archives predating
// thumbnails — showed placeholder icons in the panel forever. If this widget
// has no stored preview once mounted, capture one after its first paint
// (captureThumbnailFor waits for a capturable runtime and gives up quietly on
// empty prompt-only widgets).
//
// ONLY once the stored previews have actually arrived. Thumbnails are a deferred
// hydration collection, so for the first seconds of every cloud boot the map is empty
// — and this check read that as "no preview exists". The result was a rasterization
// per widget, then an upload per widget, on every single boot of every account that
// already had all of them. Waiting is free: nothing on screen is gated on a preview.
//
// And only for the screen the user is looking at. Capturing a widget on a screen that
// is parked off-view means rasterizing a paused, possibly not-yet-painted widget — a
// blank preview at the cost of a freeze.
onMounted(() => {
  if (!import.meta.client) return
  void thumbnails.ensureThumbnailsLoaded().then(() => {
    // An icon a server build picked but could not draw (~/widgets/iconChoice) is drawn by
    // the first browser that shows the widget. No-op when it has an icon or nothing pending.
    if (widgetVisible.value) void autoIcon.consumePending(props.widget.id).catch(() => { /* retried next mount */ })
    // Commits made on another device, the phone or a server build reach the widget's public
    // repo from here (lazy: the registry is not on the canvas's critical path).
    if (widgetVisible.value) {
      const id = props.widget.id
      void import('~/widgets/repo/sync').then((m) => m.reconcileWidgetRepo(id)).catch(() => {})
    }
    if (thumbnails.thumbnailFor(props.widget.id)) {
      // Already captured — but a library entry sharing this widget's code may
      // still be preview-less (deployed before propagation existed): fill it.
      void thumbnails.propagateThumbnail(props.widget.id)
      return
    }
    if (!widgetVisible.value) return
    void thumbnails.captureThumbnailFor(props.widget.id, { settleMs: 2500 })
  })
})

// A generation completing is independent of the prompt panel's lifecycle: if the
// user toggles to this UI view (or another panel instance) while a modify prompt
// is still streaming, the panel that started it unmounts, so its `generated` emit
// can't reload the running code. `revision` bumps once the new version is
// persisted — react to it here (the stable host) so the result always lands.
const generation = useWidgetGeneration(props.widget.id)
const builds = useWidgetBuildState()

// Only a genuinely BLANK widget (no code, no conversation, nothing running — here
// OR server-side) may fall back to the welcome hero. Once a thread exists, the chat
// IS the widget's visible state until a version lands — clicking elsewhere must not
// hide it.
function maybeRestoreWelcome() {
  if (viewMode.value !== 'prompt') return
  if (activeCode.value) return
  if (generation.generating.value) return
  if (generation.chatMessages.value.length) return
  if (builds.value[props.widget.id]) return
  view.set(props.widget.id, 'ui')
}

// The mirror of maybeRestoreWelcome: a codeless widget that already has a conversation
// (this session, after a reload, or synced from another device) — or a build running
// server-side — shows its chat, not the welcome hero.
//
// This used to run ONLY from onMounted / widget-id change, which made it a one-shot
// mount-time restore. That lost every ordering where the conversation arrives AFTER the
// box: on a second device the layout tier (400-500ms) beats the widget-doc tier
// (1000ms), so the box always mounted first. It is now also driven by the watcher below
// and by the remote-change handler, so "this widget has something to show" is derived
// state rather than a lucky mount.
// Locked widgets stay out: the prompt panel IS the editor, and the template refuses to
// render it while locked (see `viewMode === 'prompt' && !isLocked` below), so flipping
// the view would only desync state from what is on screen. The cost is that a
// conversation arriving from another device is invisible until the user unlocks — which
// is why unlocking re-runs this (see the isLocked watcher above).
async function maybeRestoreConversation() {
  if (props.isLocked || activeCode.value || viewMode.value === 'prompt') return
  // Adopt the stored thread into shared state BEFORE flipping the view. The order
  // matters: the view used to flip first and leave PromptChat to hydrate on mount, so
  // for the whole duration of that async read `chatMessages` was still empty — and any
  // pointerdown anywhere on the page ran maybeRestoreWelcome, saw an "empty" widget, and
  // flipped it straight back to the hero. The just-restored conversation disappeared and
  // was never shown again. Hydrating first makes the two checks agree at every instant.
  await hydrateWidgetThread(props.widget.id)
  // Re-check after the await: code may have landed, or the user may have opened the
  // panel themselves, while we were reading the record. Read the mode through view.get
  // rather than the computed — TS narrows `viewMode.value` to 'ui' from the guard above
  // and cannot model a ref changing across an await, so it would call this comparison
  // impossible. The freshness is exactly the point.
  if (activeCode.value || props.isLocked || view.get(props.widget.id) === 'prompt') return
  if (!generation.chatMessages.value.length && !builds.value[props.widget.id]) return
  view.set(props.widget.id, 'prompt')
}

// A conversation appearing, or a build starting on ANOTHER device, must reveal itself on
// an already-mounted box. `builds` is the cross-device job mirror (useWidgetBuildJobs)
// and `chatMessages` is the shared thread the widget applier reconciles on remote
// arrival — watching both is what turns cross-device visibility from "on next mount"
// into "live". Reading .length keeps the watcher off deep-array churn.
watch(
  () => [generation.chatMessages.value.length, !!builds.value[props.widget.id]] as const,
  ([len, building]) => {
    if (len || building) void maybeRestoreConversation()
  }
)

// Overlays this panel opens are PORTALLED to <body> — a Nuxt UI popover, dropdown or
// dialog lands under [data-reka-popper-content-wrapper], outside the widget body. So
// "the pointer went down outside this widget" was true of the composer's own "+" menu,
// and on a widget with no code and no conversation yet that folded the builder back to
// the welcome hero the moment you reached for the attach/connections menu — i.e. the
// picker was unreachable on exactly the widgets it exists to set up.
const PORTALLED_SURFACE =
  '[data-reka-popper-content-wrapper], [data-dismissable-layer], [role="dialog"], [role="menu"], [role="listbox"]'

function onDocumentPointerDown(e: PointerEvent) {
  // Cheapest checks first. This runs on EVERY pointerdown anywhere on the page, once
  // per widget on the canvas — so anything below it is multiplied by how many widgets
  // the user has. The DOM queries in particular used to run unconditionally, which
  // made a single click cost a querySelector + a closest() per widget.
  if (viewMode.value !== 'prompt') return
  if (linkPick.sourceId.value || selection.selecting.value) return
  const target = e.target
  if (!(target instanceof Node)) return
  if (target instanceof Element && target.closest(PORTALLED_SURFACE)) return
  const root = document.querySelector(`[data-widget-body="${props.widget.id}"]`)
  if (root?.contains(target)) return
  maybeRestoreWelcome()
}

function openPromptFromWelcome() {
  view.set(props.widget.id, 'prompt')
  emit('focus')
}

// ---- "You aren't on the latest version" ------------------------------------
// The builder's version rail moves a READING head, not the running code (see
// useWidgetVersionPick), so coming back here with the head parked on an older commit
// leaves one open question: which build should this widget actually run? It is asked
// once, right here, where the answer takes effect.
//
// Deliberately NOT built on useWidgetVersions: that composable pulls in the AI client,
// the connection registry and a full copy of the version history, and this component is
// mounted once per widget on the canvas. A pick only exists after someone has opened
// the builder, so the record is read on demand — nothing at all happens for the widgets
// nobody is editing.
const versionPick = useWidgetVersionPick()
const runPrompt = ref<{
  pickedId: string
  pickedN: number | null
  latestId: string
  latestN: number | null
} | null>(null)

async function evaluateRunPrompt(): Promise<void> {
  const pick = versionPick.get(props.widget.id)
  // Answered already, no pick, or the builder is on screen (the rail itself says which
  // version is being read — asking there would be asking about nothing).
  if (!pick || pick.answered || viewMode.value !== 'ui') {
    runPrompt.value = null
    return
  }
  const rec = await getWidgetRecord(props.widget.id)
  const latest = rec?.versions.at(-1)
  // Nothing to choose between: no history, the pick IS the newest, or the picked
  // version has been pruned out from under it.
  if (!rec || !latest || latest.id === pick.versionId) {
    runPrompt.value = null
    return
  }
  if (!rec.versions.some((v) => v.id === pick.versionId)) {
    runPrompt.value = null
    return
  }
  // Numbered by the same helper the rail uses, so "Run v4" names the node the user
  // actually clicked rather than a position in a list that has since been trimmed.
  const ordinals = versionOrdinals([...rec.versions].reverse(), rec.ancestry ?? [])
  runPrompt.value = {
    pickedId: pick.versionId,
    pickedN: ordinals.get(pick.versionId) ?? null,
    latestId: latest.id,
    latestN: ordinals.get(latest.id) ?? null
  }
}

watch(
  () => [viewMode.value, versionPick.pickedId(props.widget.id), props.widget.id] as const,
  () => { void evaluateRunPrompt() },
  { immediate: true }
)

/** Make a version the running one and reload the mounted runtime onto it. */
async function runVersion(versionId: string): Promise<void> {
  runPrompt.value = null
  await setActiveVersion(props.widget.id, versionId)
  await loadCode()
  // Other tabs have this widget mounted too; they reload from IndexedDB on this.
  broadcastStoreChange('widgets', props.widget.id)
}

async function onRunLatest(): Promise<void> {
  const id = runPrompt.value?.latestId
  // Back to following the newest build — the builder's tabs follow it too.
  versionPick.clear(props.widget.id)
  if (id) await runVersion(id)
}

async function onRunPicked(): Promise<void> {
  const id = runPrompt.value?.pickedId
  // The pick STAYS (it is what the Code/Wires tabs are showing) but the question is
  // settled, so returning here again doesn't re-litigate a decision already made.
  versionPick.markAnswered(props.widget.id)
  if (id) await runVersion(id)
}

// ---- Website widgets edit their URL, not their code ----
// A widget the "Insert website" tile wrote is a fixed module around one URL, so
// "Edit widget" on it means "show me a different site" — the builder would put a
// language model between the user and a field they typed themselves. Routing the
// SAME prompt view here (rather than giving the menu a second entry) keeps every
// existing door — context menu, header button, the toggle-edit shortcut, a
// group's fan-out — landing on the right editor.
const embedTarget = computed(() => readEmbedWidget(activeCode.value))
// Escape hatch: someone who wants to turn their website widget into something
// else asks for the builder explicitly, and gets it until they leave edit mode.
const forceBuilder = ref(false)
const editingEmbed = computed(() => !!embedTarget.value && !forceBuilder.value)
// A File widget (one uploaded image / video / PDF / Word / Excel file) edits its FILE the
// same way, with the same escape hatch into the builder.
const fileTarget = computed(() => readFileWidget(activeCode.value))
const editingFile = computed(() => !!fileTarget.value && !forceBuilder.value)

watch(viewMode, (mode) => {
  if (mode !== 'prompt') forceBuilder.value = false
})

function openBuilderFromEmbed() {
  forceBuilder.value = true
  emit('focus')
}

// ---- Phone widgets edit the PHONE, not their code ----
// Same routing idea as the website widget above, with no builder escape hatch:
// the module is bound to a billed resource, and "Delete phone" is the way out.
// The reactive registry lets the header, the box menu and the resize snap know
// synchronously that this box is a phone (the detector needs the code, which
// arrives from IndexedDB).
const phoneTarget = computed(() => readPhoneWidget(activeCode.value))
const phoneWidgets = usePhoneWidgets()
watch(
  [() => props.widget.id, () => phoneTarget.value?.phoneId ?? null],
  ([id, phoneId], prev) => {
    const prevId = prev?.[0]
    if (prevId && prevId !== id) phoneWidgets.set(prevId, null)
    phoneWidgets.set(id, phoneId)
  },
  { immediate: true }
)
onBeforeUnmount(() => phoneWidgets.set(props.widget.id, null))

// What this widget IS (code, or a website / photo / file / camera / phone / desktop
// starter) and which editor its edit view opens, published for the chrome around it:
// only a code widget's box shows the builder footer, and the header's edit button is
// Chat, the starter's own editor, or nothing. Written once the code is in; empty until
// then. The editor follows the routing in the template below (phone → file → embed →
// builder), read from the targets rather than `editingEmbed` / `editingFile`: the
// builder escape hatch is a moment inside an open edit view, not what the widget is.
const contentKinds = useWidgetContentKinds()
const contentEntry = computed((): WidgetContentEntry | null => {
  if (!codeLoaded.value) return null
  const kind = widgetContentKind(activeCode.value)
  const editor: WidgetEditorKind | null = phoneTarget.value
    ? 'phone'
    : fileTarget.value
      ? 'file'
      : embedTarget.value
        ? 'embed'
        : kind === 'code' ? 'builder' : null
  return { kind, editor }
})
watch(
  [() => props.widget.id, contentEntry],
  ([id, entry], prev) => {
    const prevId = prev?.[0]
    if (prevId && prevId !== id) contentKinds.set(prevId, null)
    contentKinds.set(id, entry)
  },
  { immediate: true }
)
onBeforeUnmount(() => contentKinds.set(props.widget.id, null))

const { removeWidget: removeWidgetFromStore, dashboardIdOf } = useDashboards()
function onPhoneDeleted() {
  view.set(props.widget.id, 'ui')
  const dashboardId = dashboardIdOf(props.widget.id)
  // A starter module for a dead phone has no business in the Library.
  if (dashboardId) removeWidgetFromStore(dashboardId, props.widget.id, { archive: false })
}

// The empty-hero's photo/camera/embed tiles write a starter version straight
// onto this (already codeless) widget via the dashboards store — bypassing the
// AI codegen flow entirely, so neither the `revision` watcher nor the prompt
// panel's `generated` emit fires for it. Mirror what they do after a version
// lands: reload the code, show it, and refresh the library snapshot + preview
// exactly like a saved AI generation would.
async function onEmptyHeroApplied() {
  await loadCode()
  view.set(props.widget.id, 'ui')
  emit('focus')
  void refreshLibraryAndPreview()
}

// Only listen while this widget is actually in the state the handler exists for. A
// canvas of widgets otherwise holds one document-level listener each, permanently, for
// a condition almost none of them are ever in.
let pointerBound = false
function bindPointerWatch(bind: boolean) {
  if (bind === pointerBound || !import.meta.client) return
  pointerBound = bind
  if (bind) document.addEventListener('pointerdown', onDocumentPointerDown)
  else document.removeEventListener('pointerdown', onDocumentPointerDown)
}
watch(viewMode, (mode) => bindPointerWatch(mode === 'prompt'), { immediate: true })
watch(
  () => generation.revision.value,
  async () => {
    // Read before the first await: the turn that bumped the revision drains its queue as
    // soon as it settles, and this callback runs ahead of that.
    const followUp = hasQueuedPrompts(props.widget.id)
    await loadCode()
    // A prompt queued behind this build runs next: keep the conversation on screen until
    // the last one lands, as a terminal session would.
    // With the live preview beside the chat the new build is already on screen: stay put.
    if (!followUp && !editorTabs.isPreviewing(props.widget.id)) view.set(props.widget.id, 'ui')
    // A finished codegen: refresh the library snapshot + rendered preview.
    void refreshLibraryAndPreview()
    void offerRepublish()
  }
)

// Another browser tab changed THIS widget's code (generate / restore / save) →
// reload the running code so its mounted runtime re-renders. Unlike the revision
// watcher above this only reloads: the originating tab already snapshotted the
// library + preview and broadcast that separately, and we don't yank this tab's
// view mode out from under the user. The handler reads props.widget.id lazily so
// a reused instance (id-swap) keeps filtering on its current widget.
let unbindCrossTab: (() => void) | null = null
onMounted(() => {
  unbindCrossTab = onStoreChange('widgets', (id) => {
    if (id !== props.widget.id) return
    // A remote change landing the FIRST code on a codeless widget mid-chat is a
    // build (background job / another device) completing: show the result, exactly
    // like the local revision watcher does. Later refinements keep the view as-is.
    const hadCode = !!activeCode.value
    const codeBefore = activeCode.value
    void loadCode().then(async () => {
      // New code from elsewhere (a background build, another device) is a version this
      // device has never photographed: give it its preview and its own hosted picture.
      // Another tab of this browser already did — the upload is remembered across tabs,
      // so that costs at most one extra local capture.
      if (activeCode.value && activeCode.value !== codeBefore && widgetVisible.value) {
        void thumbnails.captureThumbnailFor(props.widget.id, { settleMs: 2500 })
      }
      // …unless a prompt is queued behind that build: the conversation stays on screen
      // until the last one lands, exactly as the revision watcher does for a local build.
      if (!hadCode && activeCode.value && viewMode.value === 'prompt' && !generation.generating.value) {
        if (!hasQueuedPrompts(props.widget.id)) view.set(props.widget.id, 'ui')
        return
      }
      // No code arrived — but the change may have been a CONVERSATION (a peer's first
      // chat turn, or a background build's assistant reply). This branch used to be
      // absent, so a chat-only remote change was a silent no-op and the box stayed a
      // welcome hero. The applier has already reconciled the shared thread by now; this
      // is what makes the widget actually show it.
      if (!activeCode.value) await maybeRestoreConversation()
    })
  })
})
onBeforeUnmount(() => {
  bindPointerWatch(false)
  maybeRestoreWelcome()
  unbindCrossTab?.()
  unbindCrossTab = null
})

// Keyboard shortcut actions dispatched by useAppShortcuts (one handler per id).
const { registerHandler, unregisterHandler } = useWidgetFocus()

function handleShortcutAction(action: import('~/composables/widgets/useWidgetFocus').WidgetAction) {
  switch (action) {
    case 'toggle-edit':
      if (!props.isLocked) {
        if (viewMode.value === 'prompt') view.set(props.widget.id, 'ui')
        else editorTabs.open(props.widget.id, 'prompt')
      }
      break
    case 'toggle-lock':
      if (!props.dashboardLocked) emit('toggleLock')
      break
    case 'toggle-collapse':
      if (!props.isLocked) emit('requestToggleCollapse')
      break
    case 'toggle-tile':
      if (!props.isLocked) emit('requestToggleTile')
      break
    case 'minimize':
      if (!props.isLocked) emit('requestMinimize')
      break
    case 'toggle-maximize':
      emit('requestMaximize')
      break
    case 'toggle-fullscreen':
      emit('requestFullscreen')
      break
    case 'toggle-header':
      emit('toggleHeader')
      break
    case 'remove':
      if (!props.isLocked) emit('remove')
      break
  }
}

// Double-click to maximize lives on the header bar only (see
// DashboardWidgetBoxHeader). The body used to claim it too — the iframe
// forwarded every dblclick and the Builder panel had its own handler — which
// meant a widget could never use double-click for its own UI, and a stray
// double-click while reading one would throw it into maximize.

onMounted(() => registerHandler(props.widget.id, handleShortcutAction))
onBeforeUnmount(() => unregisterHandler(props.widget.id))
watch(
  () => props.widget.id,
  (newId, oldId) => {
    unregisterHandler(oldId)
    registerHandler(newId, handleShortcutAction)
  }
)
</script>

<template>
  <!-- Body: agentic widget runtime, or the prompt / codegen / logs editor -->
  <div class="relative flex min-h-0 flex-1 flex-col overflow-hidden" :data-widget-body="widget.id" :style="bodyStyle">
    <LazyWidgetsAppNotDeployedStrip
      v-if="isAppHere && viewMode === 'ui'"
      :widget-id="widget.id"
      :missed="backendMissed"
      @deployed="onBackendDeployed"
    />
    <!-- Lazy, all four: these are the EDITOR surfaces, and this component is mounted
         once per widget on the canvas. Un-prefixed, Nuxt links the whole builder — the
         chat, the code editor, the version rail and the codegen client behind them —
         into the boot bundle of every session, including the overwhelming majority
         that never open it. They are already gated on the view mode, so the chunk
         arrives with the editor the user just asked for. -->
    <LazyPhonesPhoneEditor
      v-if="viewMode === 'prompt' && !isLocked && phoneTarget"
      class="widget-body-panel"
      :widget-id="widget.id"
      :phone-id="phoneTarget.phoneId"
      :widget-title="widget.title"
      @close="view.set(widget.id, 'ui')"
      @rename="emit('update', { title: $event })"
      @deleted="onPhoneDeleted"
    />
    <LazyFilesFileWidgetEditor
      v-else-if="viewMode === 'prompt' && !isLocked && editingFile && fileTarget"
      class="widget-body-panel"
      :widget-id="widget.id"
      :files="activeFiles"
      :path="fileTarget.path"
      @saved="view.set(widget.id, 'ui')"
      @close="view.set(widget.id, 'ui')"
      @open-builder="openBuilderFromEmbed"
    />
    <LazyWidgetsEmbedEditor
      v-else-if="viewMode === 'prompt' && !isLocked && editingEmbed && embedTarget"
      class="widget-body-panel"
      :widget-id="widget.id"
      :embed="embedTarget"
      @saved="onGenerated({ savedVersion: true })"
      @cancel="view.set(widget.id, 'ui')"
      @open-builder="openBuilderFromEmbed"
      @rename="emit('update', { title: $event })"
    />
    <LazyWidgetsPromptPanel
      v-else-if="viewMode === 'prompt' && !isLocked"
      class="widget-body-panel"
      :widget-id="widget.id"
      :widget-title="widget.title"
      :logs="logs"
      :link-target-id="linkTargetId"
      :footer-tabs="footerTabs"
      @generated="onGenerated"
      @rename="emit('update', { title: $event })"
      @clear-logs="clearLogs"
      @link-consumed="linkTargetId = undefined"
      @log="handleLog"
    />
    <WidgetsRuntime
      v-else-if="activeCode && widgetsActive"
      ref="runtimeEl"
      class="widget-body-panel"
      :code="activeCode"
      :files="activeFiles"
      :widget-id="widget.id"
      :zoom="widget.contentZoom"
      :paused="!widgetVisible"
      :poster="poster"
      :title="widget.title"
      files-writable
      @contextmenu="emit('contextmenu', $event)"
      @focus="emit('focus')"
      @shortcut-key="emit('shortcutKey', $event)"
      @log="handleLog"
      @backend-missing="backendMissed = true"
      @open-site="onOpenSite"
      @revealed="onRuntimeRevealed"
    />
    <!-- Off-screen workspace: keep the box/layout but don't mount the live iframe.
         Only briefly visible during the workspace slide before it activates. -->
    <div
      v-else-if="activeCode"
      class="pointer-events-none flex h-full w-full items-center justify-center text-dimmed"
    >
      <UIcon name="i-lucide-layout-dashboard" class="size-5 opacity-30" />
    </div>
    <!-- Still reading this widget's code, and we know what it looked like last time.
         Pixel-identical to the cover the runtime raises a moment later, so the hand-off
         between the two is invisible — and it keeps the welcome hero (which means "this
         widget is empty") off the screen of a widget that is merely unread.
         Gated on HAVING a still: without one there is nothing better to show than the
         hero, and a widget with no stored preview is usually one with nothing in it.
         Gated on being ON SCREEN for the same reason the runtime's own poster is —
         every workspace's every screen's every widget renders a body, and one decoded
         bitmap per widget in the ACCOUNT is not a thing to put on a boot. -->
    <WidgetsBootPoster v-else-if="!codeLoaded && poster && widgetVisible" :poster="poster" decorative />
    <!-- Empty widget: the hero owns its own starter tiles, so it must NOT sit
         inside a click-through wrapper button — nested buttons are invalid and a
         tile click would bubble straight into the prompt composer. -->
    <WidgetsEmptyHero
      v-else
      class="widget-body-panel"
      :widget-id="widget.id"
      :disabled="isLocked"
      :resume="generation.chatMessages.value.length > 0"
      @create-prompt="openPromptFromWelcome"
      @applied="onEmptyHeroApplied"
    />

    <!-- The webcam circle, while this widget is the one being recorded. It lives
         INSIDE the body because the body is the crop region — Region Capture
         includes whatever is painted over its target, so this element is what
         ends up in the video. Mounted only during a take: it owns a
         ResizeObserver and window listeners, and there is one of these per
         widget on the canvas. -->
    <LazyCaptureCameraBubble v-if="recordingHere" />

    <!-- Reading an older commit, now back on the running widget: which build? -->
    <LazyWidgetsVersionRunPrompt
      v-if="runPrompt"
      :latest-n="runPrompt.latestN"
      :picked-n="runPrompt.pickedN"
      @latest="onRunLatest"
      @picked="onRunPicked"
    />

    <LazyWidgetsRepublishOverlay
      v-if="republishOpen && viewMode === 'ui'"
      :has-marketplace="republishHasMarketplace"
      :has-community="republishHasCommunity"
      @marketplace="republishMarketplace"
      @community="reshareCommunity"
      @dismiss="dismissRepublish"
    />
  </div>
</template>

<style scoped>
.widget-body-panel {
  height: 100%;
  min-height: 0;
  flex: 1 1 0%;
  animation: widget-body-in 0.32s cubic-bezier(0.22, 1, 0.36, 1) both;
}

@keyframes widget-body-in {
  from {
    opacity: 0;
    transform: translateY(6px);
  }
  to {
    opacity: 1;
    transform: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .widget-body-panel {
    animation: none;
  }
}
</style>
