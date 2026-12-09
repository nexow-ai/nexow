<script setup lang="ts">
// Side panels mounted once; push vs overlay is a CSS positioning change only so
// toggling overlay never tears down heavy panel trees (Community's feed, etc.).
// DOM order matches PANEL_ACTIONS in usePanels.ts — the strip's DEFAULT left →
// right order. Dragging the header buttons into a custom order reorders the strip
// only; open panels keep stacking in catalogue order.
//
// WHEN "ONCE" HAPPENS. Rendering every one of them on the first tick linked every
// panel tree — Community's feed, Copilot's chat, Settings' every tab — into the ENTRY
// chunk and mounted them before the dashboard the user actually booted onto. That entry chunk
// is what a phone has to download, parse and run before anything paints, and iOS
// gives a WKWebView tab a far tighter budget than desktop Chrome does. So each panel
// is now an async chunk (its own dynamic import, see panelChunks.ts) and the
// stack warms them ONE PER IDLE SLICE — the same trick useWidgetsActive plays on the
// screens you are not looking at, and ~/widgets/mountQueue plays on widget runtimes.
//
// A panel that is ALREADY OPEN when the stack first renders (persisted open state,
// or a deep link) mounts immediately: making someone wait for idle to see the panel
// they left open would be a regression they can see.
//
// This is a boot ORDERING change, not a v-if on open state. Once a panel is mounted
// it stays mounted, so the invariant above — and every scroll position and graph
// behind it — is exactly as it was.
//
// A panel opened BEFORE the warm-up reached it opens on a frame (UiPanelPlaceholder)
// and mounts once that frame has slid in — see "COLD OPENS" below. Panel data loads
// hang off the same signal (usePanelLife): nothing is fetched for a panel until it
// has been opened.
//
// CHUNK LOAD FAILURES. A Nuxt restart (`.nuxt/dist` wiped mid-session) or a stale
// deploy hash makes `import('./LibraryPanel.vue')` 503. The browser caches that
// rejected module promise, so remounting the same Lazy* URL never hits the network
// again — the open flag still flips (URL gains `?library=…`) but no `<aside>`
// appears. The only reliable recovery is reloading the app once the server is back;
// open state lives in sessionStorage, so the panel the user wanted comes back with
// the reload. Debounced + capped so a warm-up storm of 503s cannot loop.
import type { Component } from 'vue'
import { PANEL_ACTIONS } from '~/composables/ui-chrome/usePanels'
import { CUSTOM_PANEL_CHUNK, loadPanelChunk, panelChunkKey, resolvedPanelChunk } from '~/composables/ui-chrome/panelChunks'
import { PANEL_SLIDE_MS } from '~/composables/ui-chrome/useFollowPanelSlide'
import { whenIdle, whenIdleAsync } from '~/utils/idle'
import { IDLE_AFTER_MS, whenChromeQuiet } from '~/composables/ui-chrome/useChromeBusy'
import { whenBootWidgetsSettled } from '~/widgets/bootGate'

defineProps<{
  overlay: boolean
}>()

const { isPanelOpen } = usePanelBehavior()
// Overlaid, the stack floats clear of the header — under it, or above it when the
// theme puts the header on the bottom edge.
const { headerBottom } = useChromeLayout()
const { expandedPanelId, collapsePanel } = usePanelExpand()
const { t } = useI18n({ useScope: 'global' })
// User-created custom panels: rendered after the static catalogue through ONE
// shared component (so there is one async chunk for all of them, not one per id).
const { panels: customPanels } = useCustomPanels()

// A panel maximized into a sheet (title-bar expand button). The stack owns the
// two pieces that can't live inside one panel: the shared backdrop, and the
// z-index raise that lifts the whole stacking context above the chrome accent.
// Derived, never stored: the sheet exists only while its panel is actually open.
const expandedVisible = computed(() => !!expandedPanelId.value && isPanelOpen(expandedPanelId.value))

// The sheet can be shrunk from the full viewport (UiSheetResizeGrips, below). Its
// size reaches it as custom properties on the stack root, which every panel's
// `.chrome-panel-expanded` column inherits — so no panel component is involved,
// and resizing is a style change on a box that never moves in the DOM.
const { sizeFor: sheetSizeFor, styleFor: sheetStyleFor } = useSheetSize()
const sheetKey = computed(() => `panel:${expandedPanelId.value ?? ''}`)
const sheetSized = computed(() => expandedVisible.value && !!sheetSizeFor(sheetKey.value))
const sheetStyle = computed(() => (expandedVisible.value ? sheetStyleFor(sheetKey.value) : undefined))

// Closing a maximized panel (the X, the switcher, the overflow guard) restores
// it, so reopening it later lands on the normal column rather than on a sheet.
watch(
  () => (expandedPanelId.value ? isPanelOpen(expandedPanelId.value) : true),
  (stillOpen) => { if (!stillOpen) collapsePanel() }
)

function onKeydown(e: KeyboardEvent) {
  if (e.key !== 'Escape' || !expandedPanelId.value) return
  // A dialog opened FROM the sheet owns Escape first — Reka closes it on the same
  // keypress, and collapsing underneath would take both layers down at once.
  if (document.querySelector('[role="dialog"][data-state="open"],[role="alertdialog"][data-state="open"]')) return
  collapsePanel()
}
// Double-clicking a panel's title bar maximizes / restores it, as a window's does.
// One listener for every panel: it presses that title bar's own maximize control
// (UiPanelExpandButton), so there is a single code path and no id to map. Controls
// in the bar keep their own double-click.
function onStackDblclick(e: MouseEvent) {
  const target = e.target as HTMLElement | null
  const bar = target?.closest('.chrome-panel-header')
  if (!bar || target?.closest('button, a, input, textarea, select, [role="menuitem"]')) return
  bar.querySelector<HTMLElement>('[data-panel-expand]')?.click()
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))


/** Every panel id the stack can host — the static catalogue plus the user's
 *  custom panels, in template order. */
const allPanelIds = computed(() => [
  ...PANEL_ACTIONS.map(a => a.id),
  ...customPanels.value.map(p => p.id)
])

/** Hard deadline for each warm-up step. A hidden tab may never go idle in the way
 *  requestIdleCallback wants, and panels that never mount are worse than panels
 *  that mount during a busy frame: the account's connection-request badge is
 *  loaded by its panel at mount. */
const WARMUP_DEADLINE_MS = 600
/** Gap between one panel finishing its warm-up and the next starting. */
const WARMUP_STEP_MS = 120

/**
 * ONE PANEL PER IDLE SLICE.
 *
 * The warm-up used to flip a single flag, which mounted all thirteen panels in the
 * same tick — thirteen dynamic imports resolving together and thirteen component
 * trees (Community's feed, Copilot's chat, Settings' every tab) constructed back to
 * back, about a second into the boot. On a phone that lands squarely on top of the
 * canvas mounting its widgets, and it is a large part of why the app used to go deaf
 * right after the splash left.
 *
 * The flag is now a cursor: each idle slice releases the NEXT panel. The total work
 * is the same, but it is spread across frames with the browser free in between, and
 * the panels the user is most likely to reach for are released first (PANEL_ORDER).
 * Nothing about "once mounted, always mounted" changes.
 */
const warmCount = ref(0)

/** Warm-up order — most-reached-for first, so the ones a user actually opens are
 *  ready earliest. Any id not listed keeps its catalogue position after these. */
const WARMUP_PRIORITY = ['library', 'copilot', 'settings', 'account', 'connectors']

const warmOrder = computed(() => {
  const ids = allPanelIds.value
  const seen = new Set<string>()
  const out: string[] = []
  for (const id of WARMUP_PRIORITY) {
    if (ids.includes(id) && !seen.has(id)) { seen.add(id); out.push(id) }
  }
  for (const id of ids) if (!seen.has(id)) { seen.add(id); out.push(id) }
  return out
})

const warmed = computed(() => new Set(warmOrder.value.slice(0, warmCount.value)))

let warmupStop: (() => void) | null = null
let warmupGone = false
/** No input for this long before a panel is warmed: the app's one definition of "the
 *  person has paused" (the same clock parks the decorations), not merely a finger
 *  lifted between two clicks. Bounded by WARMUP_QUIET_CEILING_MS under constant input,
 *  so a busy session still gets its panels warm within a short while. */
const WARMUP_QUIET_MS = IDLE_AFTER_MS
const WARMUP_QUIET_CEILING_MS = 20_000
function stepWarmup() {
  if (warmupGone || warmCount.value >= warmOrder.value.length) return
  // Each panel waits for the input to go quiet, then for an idle slice. A panel tree is
  // a 100-400ms mount, and spending it under someone's first clicks was the largest
  // single source of blocked input in the seconds after boot (prod trace: ~1s of long
  // tasks, all warm-up). Between gestures the same mounts cost nothing anyone feels.
  // Bounded: whenChromeQuiet gives up under constant input, whenIdle has its deadline.
  const gap = warmCount.value === 0 ? WARMUP_DEADLINE_MS : WARMUP_STEP_MS
  // The first panel waits a full quiet period; the rest only confirm the last input is
  // that old, so a quiet session warms its panels one slice apart, not one period apart.
  void whenChromeQuiet(WARMUP_QUIET_MS, WARMUP_QUIET_CEILING_MS, { sinceLastInput: warmCount.value > 0 }).then(() => {
    if (warmupGone) return
    warmupStop = whenIdle(() => {
      warmCount.value++
      stepWarmup()
    }, gap)
  })
}
// Not a single panel before the boot splash has left. The warm-up used to start 600ms
// after the stack mounted — squarely inside the widget boot — and every panel tree
// mounts things that measure themselves (sub-tab shells, segmented controls, Reka's
// checkboxes reading a label's innerText): each read forces a layout of a document
// that the boot is still building. A cold-boot profile charged over a second of the
// main thread to those reads alone, under a splash that hides every panel anyway.
// The gate is bounded (it gives up on a stalled widget), so the warm-up always starts.
/**
 * PANEL CODE, AHEAD OF ANY OPEN. The warm-up above waits for the person to pause, so
 * an active session can reach for a panel long before the warm-up reaches it. The
 * code is fetched separately and sooner — one chunk per idle slice once the boot has
 * settled, with no quiet period — because it costs a module parse, not a mount: no
 * component is built and no data is asked for. A cold open then swaps its frame for
 * the real panel right as the slide ends, instead of waiting on the network.
 */
const PREFETCH_DEADLINE_MS = 2_000
async function prefetchChunks() {
  for (const id of warmOrder.value) {
    if (warmupGone) return
    if (resolvedPanelChunk(id)) continue
    await whenIdleAsync(PREFETCH_DEADLINE_MS)
    if (warmupGone) return
    // A failure is reported where it matters — when the stack asks for the panel.
    await loadPanelChunk(id).catch(() => {})
  }
}
onMounted(() => {
  void whenBootWidgetsSettled().then(() => {
    if (warmupGone) return
    stepWarmup()
    void prefetchChunks()
  })
})
onBeforeUnmount(() => { warmupGone = true; warmupStop?.(); warmupStop = null })

/**
 * DORMANT PANELS.
 *
 * A closed panel is not unmounted (that is the whole point of this stack) and it is not
 * `display: none` either — its root is `width: 0; overflow: hidden`, so its entire tree
 * stays laid out at full width inside a zero-width clip box. The browser keeps
 * rendering it: measured on an idle dashboard, 40 of the 47 running CSS animations were
 * inside panels nobody had opened — 17 venue-card border spins in Connections alone.
 *
 * `content-visibility: hidden` is exactly the tool for this: it skips layout, paint and
 * animation for the subtree while keeping the DOM and every component's state, which is
 * the invariant this stack exists to protect. Applied through Vue's class fallthrough
 * (every panel is a single-root <aside>) so this stays one file rather than thirteen.
 *
 * Applied on a DELAY, never during the close: the panel's width animates to zero over
 * 200ms, and blanking the contents on frame one would show a shrinking empty strip
 * instead of the panel sliding shut. Removed immediately on open, so nothing is ever
 * dormant while it is visible.
 *
 * THE INVARIANT THIS CREATES — a panel component must NOT measure itself at mount.
 *
 * The watch below is `immediate: true`, so every closed panel goes dormant a beat after
 * boot, and the staggered warm-up mounts most panels AFTER that. So a panel component
 * now routinely mounts inside a `content-visibility: hidden` subtree, where it measures
 * 0×0. Anything that reads getBoundingClientRect / clientWidth / scrollHeight in
 * `onMounted` and keeps the answer will render at zero size — only on first open, with
 * no error. Nothing violates this today (the one mount-time measurement in the tree,
 * PublicProfileHero, is covered by a ResizeObserver on the same element plus a
 * `<= 0 means assume room` fallback), but a chart, a virtual list, the Community
 * span-grid or the Marketplace mosaic are exactly the shape that would. Measure from a
 * ResizeObserver or on first interaction, not from onMounted.
 *
 * Also a deliberate, user-visible consequence: `content-visibility: hidden` (unlike
 * `auto`) takes the subtree out of find-in-page, so Ctrl+F no longer matches text in a
 * closed panel. That is the intent — a closed panel is not on screen — but it is a
 * behaviour change, not a pure optimisation.
 */
const PANEL_CLOSE_MS = 260
const dormant = reactive<Record<string, boolean>>({})
const dormantTimers = new Map<string, ReturnType<typeof setTimeout>>()

function setDormant(id: string, closed: boolean, atOnce = false) {
  const pending = dormantTimers.get(id)
  if (pending) { clearTimeout(pending); dormantTimers.delete(id) }
  if (!closed) { dormant[id] = false; return }
  if (atOnce) { dormant[id] = true; return }
  dormantTimers.set(id, setTimeout(() => {
    dormantTimers.delete(id)
    // Re-check: the user may have reopened it inside the window.
    if (!isPanelOpen(id)) dormant[id] = true
  }, PANEL_CLOSE_MS))
}

// The delay is for a panel CLOSING — one that is closed when the stack first renders
// has nothing to slide shut, and waiting 260ms to park it hands every warm-up panel a
// full style and layout pass at the busiest moment of the boot, for a subtree nobody
// can see. Those start dormant. A panel that is already open mounts live, as before.
watch(
  () => allPanelIds.value.map(id => isPanelOpen(id)),
  (states, prev) => { allPanelIds.value.forEach((id, i) => setDormant(id, !states[i], prev === undefined)) },
  { immediate: true }
)
onBeforeUnmount(() => {
  for (const t of dormantTimers.values()) clearTimeout(t)
  dormantTimers.clear()
})

/**
 * OPENING AND CLOSING: a snap and a compositor slide, not a width transition.
 *
 * Every panel declares `transition-[width]` on its root. In push mode that animated the
 * app column's width for 200ms: twelve frames of the header reflowing, the canvas
 * re-measuring and the chrome accent re-reading the chrome — measured on a production
 * build, three of every four frames of a panel open dropped, and switching those three
 * off together was the only thing that made it smooth (test/perf ablation: 79% → 11%).
 *
 * So the width now SNAPS (main.css overrides the transition) — one relayout of the
 * column, the canvas adopting its final width at once (DashboardCanvas) — and what the
 * eye follows is the panel's own content sliding in over the strip the snap opened, as a
 * transform animation the compositor runs alone. Closing is the mirror: the stack holds
 * the column at the panel's width (`--nexow-panel-w`) for the length of the slide-out,
 * then lets it go. Both are classes on the panel root, like `chrome-panel-dormant`.
 * Chrome standing against the panels' border (the toolbar tray, the dock) rides the
 * same slide on the compositor — see useFollowPanelSlide.
 */
const { widthFor } = usePanelBehavior()
const sliding = reactive<Record<string, 'in' | 'out' | undefined>>({})
const slideTimers = new Map<string, ReturnType<typeof setTimeout>>()
function slide(id: string, dir: 'in' | 'out') {
  const pending = slideTimers.get(id)
  if (pending) clearTimeout(pending)
  sliding[id] = dir
  slideTimers.set(id, setTimeout(() => {
    slideTimers.delete(id)
    sliding[id] = undefined
  }, PANEL_SLIDE_MS))
}
let openBefore = new Map<string, boolean>()
watch(
  () => allPanelIds.value.map(id => [id, isPanelOpen(id)] as const),
  (states) => {
    const next = new Map(states)
    // The first reading is the stack's initial state: nothing is moving yet.
    if (openBefore.size) {
      for (const [id, open] of next) {
        const was = openBefore.get(id)
        if (was !== undefined && was !== open) slide(id, open ? 'in' : 'out')
      }
    }
    openBefore = next
  },
  { immediate: true }
)
onBeforeUnmount(() => {
  for (const t of slideTimers.values()) clearTimeout(t)
  slideTimers.clear()
})

/**
 * COLD OPENS: THE FRAME FIRST, THE PANEL AT REST.
 *
 * Opening a panel moves the canvas, the toolbar and the dock at once — they are all
 * positioned from the open FLAG (usePanelBehavior's openPanelsWidth). A panel the
 * warm-up had not reached yet used to mount only then: fetch its chunk (seconds on a
 * cold dev server), build its tree (100-400ms), and only then appear. The toolbar
 * jumped aside, and the panel turned up afterwards with its slide long over.
 *
 * Now every open is answered on the same frame. If the real panel is not mounted,
 * UiPanelPlaceholder — the same column and title bar — slides in, and the real panel
 * takes its place once the slide is done: its mount lands on a panel at rest instead
 * of on the animation, and never before its code is in.
 *
 * settled   — open and done sliding in: on screen, at rest.
 * activated — has settled at least once (sticky). A cold panel mounts on it, and the
 *             panels' data loads hang off it through UiPanelScope (usePanelLife), so
 *             a panel the warm-up mounted in the background fetches nothing until
 *             someone opens it. A panel opened and shut again inside its slide never
 *             activates — there was nothing to show it for.
 */
const settled = (id: string) => isPanelOpen(id) && sliding[id] !== 'in'
const activated = reactive<Record<string, boolean>>({})
watch(
  () => allPanelIds.value.map(id => settled(id)),
  (states) => {
    allPanelIds.value.forEach((id, i) => { if (states[i]) activated[id] = true })
  },
  { immediate: true }
)

/** Class handed to each panel root — see `dormant` and `sliding` above. */
const paneClass = (id: string) => [
  dormant[id] ? 'chrome-panel-dormant' : '',
  sliding[id] === 'in' ? 'chrome-panel-sliding-in' : sliding[id] === 'out' ? 'chrome-panel-sliding-out' : ''
]
/** While a panel slides shut its column keeps the width the content is leaving. */
const paneStyle = (id: string) => (sliding[id] === 'out' ? { '--nexow-panel-w': `${widthFor(id)}px` } : undefined)

/** Filename fragment each panel's async chunk URL contains. */
const CHUNK_MARK: Record<string, string> = {
  library: 'LibraryPanel',
  copilot: 'CopilotPanel',
  account: 'AccountPanel',
  reputation: 'ReputationPanel',
  community: 'CommunityPanel',
  store: 'marketplace/StorePanel',
  connectors: 'ConnectionsPanel',
  themes: 'ThemesPanel',
  settings: 'SettingsPanel'
}

const RELOAD_KEY = 'nexow-panel-chunk-reload'
const RELOAD_CAP = 2
/** Wait for a Nuxt restart / deploy to finish serving before reloading. */
const RELOAD_DEBOUNCE_MS = 2_000

let reloadTimer: ReturnType<typeof setTimeout> | null = null
const deadChunks = reactive<Record<string, boolean>>({})

function scheduleChunkReload() {
  if (!import.meta.client) return
  if (reloadTimer) return
  let count = 0
  try { count = Number(sessionStorage.getItem(RELOAD_KEY) || 0) }
  catch { /* private mode */ }
  if (count >= RELOAD_CAP) return

  reloadTimer = setTimeout(() => {
    reloadTimer = null
    try { sessionStorage.setItem(RELOAD_KEY, String(count + 1)) }
    catch { /* private mode */ }
    reloadNuxtApp({ force: true, persistState: true })
  }, RELOAD_DEBOUNCE_MS)
}

function noteChunkError(raw: unknown) {
  const msg = raw instanceof Error ? raw.message : String(raw ?? '')
  if (!/Failed to fetch dynamically imported module|error loading dynamically imported module|Loading chunk \d+ failed/i.test(msg)) {
    return
  }
  for (const a of PANEL_ACTIONS) {
    const mark = CHUNK_MARK[a.id]
    if (!(mark && msg.includes(mark))) continue
    deadChunks[a.id] = true
    // Only reload immediately when the dead chunk is one the user can already
    // see (persisted open / deep link). Warm-up failures of closed panels stay
    // quiet — opening that panel later triggers the same reload path.
    if (isPanelOpen(a.id) || activated[a.id]) scheduleChunkReload()
  }
  // Every custom panel shares one chunk, so its death marks them all.
  if (msg.includes('CustomPanel')) {
    for (const p of customPanels.value) {
      deadChunks[p.id] = true
      if (isPanelOpen(p.id) || activated[p.id]) scheduleChunkReload()
    }
  }
}

const onChunkWindowError = (ev: ErrorEvent) => noteChunkError(ev.error ?? ev.message)
const onChunkRejection = (ev: PromiseRejectionEvent) => noteChunkError(ev.reason)

onMounted(() => {
  window.addEventListener('error', onChunkWindowError)
  window.addEventListener('unhandledrejection', onChunkRejection)
  // A successful stretch without another failure clears the reload budget so a
  // later mid-session restart can still recover.
  window.setTimeout(() => {
    try { sessionStorage.removeItem(RELOAD_KEY) }
    catch { /* private mode */ }
  }, 30_000)
})
onBeforeUnmount(() => {
  window.removeEventListener('error', onChunkWindowError)
  window.removeEventListener('unhandledrejection', onChunkRejection)
  if (reloadTimer) clearTimeout(reloadTimer)
})

/** Each panel's component once its chunk is in, by chunk key (all custom panels
 *  share one). shallowReactive: the components themselves are markRaw'd. */
const chunks = shallowReactive<Record<string, Component>>({})
const componentFor = (id: string) => chunks[panelChunkKey(id)]

function requestChunk(id: string) {
  const key = panelChunkKey(id)
  if (chunks[key]) return
  const ready = resolvedPanelChunk(id)
  if (ready) {
    chunks[key] = ready
    return
  }
  loadPanelChunk(id).then(
    (component) => { chunks[key] ??= component },
    (err: unknown) => {
      // The import is the one place that KNOWS which panel failed — no need to read
      // it out of an error message. Every custom panel shares the chunk that died.
      const ids = key === CUSTOM_PANEL_CHUNK ? customPanels.value.map(p => p.id) : [id]
      for (const dead of ids) {
        deadChunks[dead] = true
        if (isPanelOpen(dead) || activated[dead]) scheduleChunkReload()
      }
      noteChunkError(err)
    }
  )
}

// A panel's code is asked for when the warm-up reaches it or someone opens it,
// whichever comes first (the idle prefetch usually has it in hand by then).
watch(
  () => allPanelIds.value.filter(id => warmed.value.has(id) || isPanelOpen(id)),
  (ids) => { for (const id of ids) requestChunk(id) },
  { immediate: true }
)

/** The real panel is mounted once its code is in and either the warm-up has reached
 *  it (closed, in the background — the point of the warm-up) or it has been shown.
 *  A warm-up step that lands in the middle of the panel's own open slide waits for
 *  the slide: a panel arriving mid-animation would restart it from the edge. Sticky
 *  — once mounted, a panel stays mounted. */
const rendered = reactive<Record<string, boolean>>({})
const wantsReal = (id: string) =>
  !!componentFor(id)
  && (activated[id] === true || (warmed.value.has(id) && !(isPanelOpen(id) && sliding[id] === 'in')))
watch(
  () => allPanelIds.value.map(id => wantsReal(id)),
  (wants) => {
    allPanelIds.value.forEach((id, i) => { if (wants[i]) rendered[id] = true })
  },
  { immediate: true }
)

/** The frame stands in while the panel is on screen (or sliding off it) without its
 *  real component. */
const showsFrame = (id: string) => !rendered[id] && (isPanelOpen(id) || sliding[id] === 'out')

/** Title on a cold panel's frame — the one its own title bar shows. */
const FRAME_TITLE_KEY: Record<string, string> = {
  copilot: 'copilot.title',
  account: 'header.account',
  community: 'community.title',
  library: 'library.title',
  connectors: 'connections.title',
  settings: 'settings.title'
}

// Opening a panel whose chunk already died: don't wait for the debounced warm-up
// reload — the user just asked for it. Same capped reloadNuxtApp path.
watch(
  () => allPanelIds.value.map(id => isPanelOpen(id)),
  (states, prev) => {
    allPanelIds.value.forEach((id, i) => {
      if (states[i] && !prev?.[i] && deadChunks[id]) scheduleChunkReload()
    })
  }
)
</script>

<template>
  <!-- z-[70]: above the header (z-50), bottom dock (z-35) and toolbar dock
       (z-30) in both push and overlay, so their glows never paint over panel
       chrome. The chrome accent (z-80) sits above the stack on purpose: docked it
       rules the panels' title bars (its comet never runs down their borders).
       z-[85] while a panel is maximized: that one is a modal over the whole app,
       so for as long as it is up the accent has to pass BEHIND the stack.

       --docked is the class the chrome styles off: pushed, the stack stands on the
       header's own row, so the accent takes over the title bars' rule and the tab
       rows hang their tabs from it (see main.css). Overlaid there is no such line
       to join, and every panel keeps its own borders. -->
  <div
    class="chrome-panel-stack flex shrink-0 transition-[top,box-shadow] duration-200 ease-out"
    :class="[
      overlay
        ? ['chrome-panel-stack--overlay fixed right-0 h-auto', headerBottom ? 'top-0 bottom-(--nexow-chrome-bar-size)' : 'top-(--nexow-chrome-bar-size) bottom-0']
        : 'chrome-panel-stack--docked relative h-full',
      expandedVisible ? 'z-[85]' : 'z-[70]',
      sheetSized ? 'chrome-panel-stack--sheet-sized' : ''
    ]"
    :style="sheetStyle"
    @dblclick="onStackDblclick"
  >
    <!-- Backdrop for the maximized panel. One for the stack, not one per panel: it
         has to sit under the sheet (z-86, from .chrome-panel-expanded) and over
         every OTHER panel column — and those columns ride the stack's own raised
         stacking context, so a backdrop teleported to <body> could never get
         between them. Plain v-if, no <Transition>: the fade is a CSS animation so
         that nothing but the panels is ever a child of the stack. -->
    <div
      v-if="expandedVisible"
      class="chrome-panel-backdrop fixed inset-0 z-[85] bg-black/50 backdrop-blur-sm"
      aria-hidden="true"
      @click="collapsePanel()"
    />
    <!-- The sheet's resize grips. They cannot live inside the sheet (it is each
         panel's own column, nine components), so they ride a frame with the SAME
         geometry rule one layer above it: pointer-transparent except for the grips. -->
    <div v-if="expandedVisible" class="chrome-panel-sheet-frame">
      <UiSheetResizeGrips :size-key="sheetKey" />
    </div>

    <!-- Same order as PANEL_ACTIONS (the strip's default left → right). v-if gates the FIRST
         mount only (see the header) — Vue keeps the template's order as each
         one arrives, so a panel that mounts early can't jump the queue. UiPanelScope
         renders nothing of its own (the <aside> stays a direct child); it hands the
         panel inside it the settled/activated flags its data loads wait for. -->
    <UiPanelScope
      v-for="a in PANEL_ACTIONS"
      :key="a.id"
      :settled="settled(a.id)"
      :activated="activated[a.id] === true"
    >
      <component
        :is="componentFor(a.id)"
        v-if="rendered[a.id]"
        :class="paneClass(a.id)"
        :style="paneStyle(a.id)"
      />
      <UiPanelPlaceholder
        v-else-if="showsFrame(a.id)"
        :panel-id="a.id"
        :title="t(FRAME_TITLE_KEY[a.id] ?? `header.${a.labelKey}`)"
        :icon="a.icon"
        :class="paneClass(a.id)"
        :style="paneStyle(a.id)"
      />
    </UiPanelScope>
    <!-- User-created custom panels, after the catalogue. One component for all of
         them; each panel's heavy part (the widget runtime) is v-if'd on its open
         flag inside, so the warm-up mounts only the cheap closed shells. -->
    <UiPanelScope
      v-for="p in customPanels"
      :key="p.id"
      :settled="settled(p.id)"
      :activated="activated[p.id] === true"
    >
      <component
        :is="componentFor(p.id)"
        v-if="rendered[p.id]"
        :panel="p"
        :class="paneClass(p.id)"
        :style="paneStyle(p.id)"
      />
      <UiPanelPlaceholder
        v-else-if="showsFrame(p.id)"
        :panel-id="p.id"
        :title="p.title"
        :icon="p.icon"
        :class="paneClass(p.id)"
        :style="paneStyle(p.id)"
      />
    </UiPanelScope>
  </div>
</template>
