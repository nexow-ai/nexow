// useHeaderResponsive — the single source of truth for the header's responsive /
// overflow behaviour. One hand-rolled ResizeObserver watches the <header> root AND the
// tab nav, and drives a STAGED, priority-ordered degradation as the header narrows.
//
// The TABS degrade themselves first — titles drop to letters, then the leftovers
// move into a "+N" popover — because that is reversible per screen and costs no
// controls. The CHROME is only touched once the strip has nothing left to give,
// i.e. once its region would fall below `minTabRegionW` (the active screen as a
// letter + the "+N" chip + the add button). Only then:
//   stage 1 — the full wordmark renders as the square icon (view only — it never
//             mutates the saved Appearance `logo` pref);
//   stage 2 — the sidebar panel buttons collapse to a single trigger + popover.
// The panel buttons are last on purpose: merging a strip of one-tap toggles into a
// hamburger hides real controls behind an extra click, so it waits until the width
// genuinely isn't there (a phone, a split window), not merely until a screen tab
// would rather have the room. The floating toolbar is independent of this system
// (users can dock it and show/hide tools themselves). While any stage is active the
// header's own padding + gaps tighten to reclaim more space.
//
// Two width sources, kept deliberately separate to avoid a ResizeObserver feedback
// loop:
//   1. The STAGE DECISION is arithmetic: from `available` (= clientWidth − the
//      *expanded* padding, snapshotted while expanded) and the wordmark's collapse
//      saving (also snapshotted while expanded), it computes the minimum number of
//      collapse stages needed to leave the strip its working minimum. clientWidth is
//      the header's padding-box and is fixed by `absolute inset-x-0`, so it is
//      invariant to the padding/gap we shrink when collapsed — the decision can
//      never change the number it was decided from.
//   2. The TAB FIT uses the flex-1 nav's own live clientWidth. Because the nav is
//      flex-1 + min-w-0, its width is set by its siblings (the chrome) and is
//      independent of how many tabs we put inside it, so measuring it and then
//      changing the tab count never feeds back.
//      That is also why the observer watches the NAV, not only the header: the
//      header is pinned `absolute inset-x-0`, so it never resizes when the chrome
//      beside the tabs does — the panel buttons animating their width through a
//      collapse stage, their labels being switched on or off, the brand column
//      following the workspace rail, a locale with longer panel names. Measured off
//      the header alone, the fit kept the width from before the change (often one
//      frame into the panels' 200ms transition), and the strip either packed screens
//      into "+N" beside a run of empty header or ran its tabs under the panels.
//
// Measurement is client only; on the server (and before the first measure)
// everything renders fully expanded, byte-identical to the pre-feature markup, so
// there is no hydration flash. Follows the module-singleton pattern of
// useToolbar/usePersistedState and the ResizeObserver teardown of DashboardCanvas.

import { bootSplashUp, whenBootWidgetsSettled } from '~/widgets/bootGate'
import type { LogoMode } from '~/composables/settings/useAppearance'
import { useScreenTabLabels } from '~/composables/ui-chrome/useTabLabels'

export interface TabLayout {
  /** Tab ids to render in the strip, in display order. */
  visibleIds: string[]
  /** Tab ids hidden behind the "+N" popover, in display order. */
  overflowIds: string[]
  /** Whether the "+N" trigger should show at all. */
  showOverflow: boolean
  /** Tabs render as letter/emoji only so more screens fit before overflowing. */
  iconOnly: boolean
}

export interface HeaderResponsiveApi {
  /** True once the client has taken its first measurement. */
  measured: Ref<boolean>
  /** True while any collapse stage is active (drives the header's tighter padding). */
  compact: ComputedRef<boolean>
  /** Stage 2 — the last resort: the sidebar panel buttons collapse to a popover. */
  sidebarCollapsed: ComputedRef<boolean>
  /** The brand variant to render (downgrades full→short at stage 1). */
  brandMode: ComputedRef<LogoMode>
  /** Which screen tabs are visible vs. overflowed. */
  tabLayout: ComputedRef<TabLayout>
  /** Attach the observer to the <header> el; returns a disposer. */
  registerHeaderEl: (el: HTMLElement) => () => void
  /** Report a group root element used to measure natural widths (and re-measure). */
  reportChromeEls: (els: Partial<ChromeEls>) => void
  /** Report per-tab natural widths (id → px) measured from the mirror row. */
  reportTabWidths: (map: Map<string, number>) => void
  /** Report per-tab icon-only widths. When set, a crowded strip hides titles
   *  before overflowing into "+N", so many screens stay visible as letters. */
  reportTabCompactWidths: (map: Map<string, number>) => void
  /** Freeze / unfreeze layout application while an interaction is in flight. */
  lock: () => void
  unlock: () => void
}

interface ChromeEls {
  brand: HTMLElement | null
  sidebar: HTMLElement | null
  tabsNav: HTMLElement | null
}

// Hysteresis band (px) so dragging the window edge across a stage boundary doesn't
// oscillate between collapse levels.
const BAND = 8

// When the header widens (overlay on, panels close, window grows), release collapse
// stages one step at a time so chrome/tabs don't snap back to fully expanded.
const STAGE_RELEASE_MS = 65

// Nominal widths (px) used only until the strip reports its mirrors: a tab with a
// title, and the same tab as a bare letter.
const NOMINAL_TAB_W = 120
const NOMINAL_ICON_TAB_W = 32

let singleton: HeaderResponsiveApi | null = null

function build(): HeaderResponsiveApi {
  const { dashboards, activeId, workspaces, activeWorkspaceId } = useDashboards()
  // The strip fitted here is whichever list the header carries: the screens, or the
  // workspaces when the theme swaps them in (useChromeLayout). Only ids and the count
  // are read, so either list fits the same way.
  const { workspacesInHeader } = useChromeLayout()
  const headerItems = computed(() => (workspacesInHeader.value ? workspaces.value : dashboards.value))
  const headerActiveId = computed(() => (workspacesInHeader.value ? activeWorkspaceId.value : activeId.value))
  const { effectivePrefs } = useAppearance()
  const { visiblePanels } = usePanels()
  // 'auto' (the default) leaves the fit below in charge; the other two override it.
  const { mode: labelMode } = useScreenTabLabels()

  // --- Reactive measurement state -------------------------------------------
  const metrics = reactive({
    clientW: 0, // header padding-box width — invariant to our own padding/gap changes
    padX: 0, // the *expanded* horizontal padding, snapshotted while expanded
    expandedChromeW: 0, // non-tab width when everything is expanded (stage decision)
    tabRegionW: 0, // the tab nav's live width (drives the tab fit)
    // Width reclaimed by the stage-1 wordmark downgrade, snapshotted while expanded
    // so the decision stays internally consistent with expandedChromeW.
    saveLogo: 0,
    tabGapW: 4, // gap-1 between tabs
    addBtnW: 28, // trailing add-screen (+) button
    overflowChipW: 48 // the "+N" trigger
  })
  const measured = ref(false)
  const tabWidths = ref<Map<string, number>>(new Map())
  const tabCompactWidths = ref<Map<string, number>>(new Map())
  const interactionLock = ref(0)

  // The collapse stage (0..2) + tab layout we currently render. Updated from the
  // raw computeds below only while unlocked, so nothing reshuffles under an open
  // popover / drag / rename.
  const appliedStage = ref(0)
  const appliedTabLayout = ref<TabLayout>({
    visibleIds: headerItems.value.map(d => d.id),
    overflowIds: [],
    showOverflow: false,
    iconOnly: false
  })

  // --- Non-reactive scratch (element handles, observer, rAF) -----------------
  let headerEl: HTMLElement | null = null
  const els: ChromeEls = { brand: null, sidebar: null, tabsNav: null }
  let observer: ResizeObserver | null = null
  /** The nav the observer is watching, so a re-mounted strip moves the watch over. */
  let observedNav: HTMLElement | null = null
  let rafId: number | null = null
  let stageReleaseTimer: ReturnType<typeof setTimeout> | null = null

  // --- Derived thresholds ----------------------------------------------------
  // Padding-invariant content width for the stage decision (see file header).
  const available = computed(() => Math.max(0, metrics.clientW - metrics.padX))

  function median(values: number[], fallback: number): number {
    if (!values.length) return fallback
    const sorted = values.slice().sort((a, b) => a - b)
    return sorted[Math.floor(sorted.length / 2)] ?? fallback
  }

  const fallbackTabW = computed(() => median([...tabWidths.value.values()], NOMINAL_TAB_W))
  const fallbackIconTabW = computed(() =>
    median([...tabCompactWidths.value.values()], NOMINAL_ICON_TAB_W)
  )

  // The narrowest the tab strip can still do its job in: the active screen as a
  // letter, the "+N" chip holding every other screen, and the trailing add button.
  // Every tab but the active one can move into that chip, so once the strip is down
  // to this the degradation ladder has run out — and only THEN is it worth taking
  // width off the chrome (see the stage order in the file header).
  const minTabRegionW = computed(() => {
    const count = headerItems.value.length
    if (!count) return metrics.addBtnW
    const active = headerActiveId.value
    const activeW = (active ? tabCompactWidths.value.get(active) : undefined)
      ?? fallbackIconTabW.value
    const chip = count > 1 ? metrics.overflowChipW + metrics.tabGapW : 0
    return activeW + chip + metrics.tabGapW + metrics.addBtnW
  })

  // Minimum collapse stage (0..2) that leaves the strip its working minimum at width
  // `avail`. Tabs give up titles and overflow into "+N" on their own (see
  // rawTabLayout), so a header that merely can't show every title still returns 0:
  // the chrome only yields once even one letter + the chip wouldn't fit.
  // Monotonically non-increasing in `avail`, which is what makes the hysteresis
  // band below meaningful.
  function stageFor(avail: number): number {
    if (avail <= 0 || metrics.expandedChromeW <= 0) return 0
    const region0 = avail - metrics.expandedChromeW
    const need = minTabRegionW.value
    if (region0 >= need) return 0
    if (region0 + metrics.saveLogo >= need) return 1
    return 2
  }

  const rawStage = computed(() => {
    if (!measured.value) return 0
    const want = stageFor(available.value)
    const applied = appliedStage.value
    // Collapse more (or hold) immediately; only release a stage once we've cleared
    // the boundary by BAND (hysteresis), so a drag across it doesn't oscillate.
    if (want >= applied) return want
    return Math.min(applied, stageFor(available.value - BAND))
  })

  function emptyLayout(): TabLayout {
    return { visibleIds: [], overflowIds: [], showOverflow: false, iconOnly: false }
  }

  function fit(
    order: string[],
    regionW: number,
    widths: Map<string, number>,
    iconOnly: boolean
  ): TabLayout {
    if (order.length === 0) return emptyLayout()
    const gap = metrics.tabGapW
    const w = (id: string) => widths.get(id) ?? fallbackTabW.value
    const total = order.reduce((s, id, i) => s + w(id) + (i ? gap : 0), 0)
    const usable = regionW - metrics.addBtnW // the add(+) button is always present
    if (total <= usable) {
      return { visibleIds: order.slice(), overflowIds: [], showOverflow: false, iconOnly }
    }

    // Reserve the "+N" chip, then greedily take the left prefix that fits.
    const budget = usable - metrics.overflowChipW - gap
    const visible: string[] = []
    let used = 0
    for (const id of order) {
      const add = w(id) + (visible.length ? gap : 0)
      if (used + add <= budget) { visible.push(id); used += add }
      else break
    }
    // Guarantee the active tab is visible: evict from the tail until it fits.
    const active = headerActiveId.value
    if (active && !visible.includes(active)) {
      while (visible.length && used + w(active) + gap > budget) {
        const last = visible.pop() as string
        used -= w(last) + gap
      }
      visible.push(active)
    }
    // Pathological: a single tab wider than the whole region — show it alone
    // (its label clips via min-w-0 + truncate) rather than widen the header.
    if (visible.length === 0 && active) visible.push(active)

    const vset = new Set(visible)
    return {
      visibleIds: order.filter(id => vset.has(id)),
      overflowIds: order.filter(id => !vset.has(id)),
      showOverflow: order.some(id => !vset.has(id)),
      iconOnly
    }
  }

  const rawTabLayout = computed<TabLayout>(() => {
    const order = headerItems.value.map(d => d.id)
    // No real width yet → show everything (also the SSR / test-DOM case). An
    // explicit icons-only pref still applies here: a strip persisted as icons
    // must not flash its titles for the frame before the header measures.
    if (!measured.value || metrics.tabRegionW <= 0) {
      return { visibleIds: order, overflowIds: [], showOverflow: false, iconOnly: labelMode.value === 'icons' }
    }
    // An explicit label mode overrides the measurement in either direction: keep
    // every title and let the strip overflow into "+N" sooner, or go icon-only
    // even when the names would have fit. 'auto' is the measured default below.
    const mode = labelMode.value
    if (mode === 'icons' && tabCompactWidths.value.size) {
      return fit(order, metrics.tabRegionW, tabCompactWidths.value, true)
    }
    // 'titles' (name, no letter) fits against the same natural widths as
    // 'names': the strip reports its mirror without the letter while that mode
    // is on, so the map already describes the narrower tab.
    const full = fit(order, metrics.tabRegionW, tabWidths.value, false)
    if (mode === 'names' || mode === 'titles') return full
    // Titles first; if they overflow and we know the icon-only widths, hide
    // names so more screens stay in the strip before the "+N" chip.
    if (!full.showOverflow || !tabCompactWidths.value.size) return full
    return fit(order, metrics.tabRegionW, tabCompactWidths.value, true)
  })

  // --- Measurement -----------------------------------------------------------
  function scheduleMeasure() {
    // Environments without rAF (e.g. the test DOM): measure synchronously.
    if (typeof requestAnimationFrame === 'undefined') { measure(); return }
    if (rafId != null) return
    rafId = requestAnimationFrame(() => { rafId = null; measure() })
  }

  // Snapshot the padding-invariant decision metrics + the wordmark saving from the
  // LIVE fully-expanded DOM. Only valid at stage 0 (every group expanded), so
  // callers gate on appliedStage === 0. While collapsed these stay frozen at their
  // last expanded values, so editing what the chrome contains while it is already
  // collapsed (hiding a panel button, switching the logo pref to 'full') only
  // perturbs the "can we expand again" decision — which re-seeds the moment the
  // header reaches stage 0, self-healing in a frame. Not worth incremental
  // bookkeeping: re-measuring while collapsed would fold the tightened compact
  // padding/gap into the expanded reference.
  function seed() {
    if (!headerEl || !els.tabsNav) return
    const hRect = headerEl.getBoundingClientRect()
    const cs = getComputedStyle(headerEl)
    const padL = parseFloat(cs.paddingLeft) || 0
    const padR = parseFloat(cs.paddingRight) || 0
    metrics.padX = padL + padR
    const contentLeft = hRect.left + padL
    const contentRight = hRect.right - padR
    const t = els.tabsNav.getBoundingClientRect()
    // Everything left of the tab nav + everything right of it = all non-tab
    // chrome, dividers and gaps — measured, never hardcoded.
    metrics.expandedChromeW = Math.max(0, Math.round((t.left - contentLeft) + (contentRight - t.right)))

    // One sm square button ≈ the short logo mark.
    const firstBtn = els.sidebar?.querySelector('button') as HTMLElement | null
    const markW = firstBtn ? Math.round(firstBtn.getBoundingClientRect().width) : 28
    const brandW = els.brand ? Math.round(els.brand.getBoundingClientRect().width) : 0
    // Mirrors the render: the brand only downgrades from the full wordmark.
    metrics.saveLogo = effectivePrefs.value.logo === 'full' ? Math.max(0, brandW - markW) : 0

    const gap = parseFloat(getComputedStyle(els.tabsNav).columnGap)
    if (!Number.isNaN(gap)) metrics.tabGapW = gap
  }

  // Nothing is measured until the boot splash has left: the header's ResizeObserver
  // fires on every mount the boot makes beside it, and each measure here is a layout
  // read that forces a layout of the half-built document. The first measure comes
  // with the gate (bounded), and nothing in the header is visible before it anyway.
  let bootDone = !import.meta.client || !bootSplashUp()
  let bootWaited = false
  function measure() {
    if (!bootDone) {
      if (!bootWaited) {
        bootWaited = true
        void whenBootWidgetsSettled().then(() => { bootDone = true; measure() })
      }
      return
    }
    if (!headerEl) return
    const clientW = Math.round(headerEl.clientWidth)
    if (clientW !== metrics.clientW) metrics.clientW = clientW
    // Live tab-region width — content-independent (flex-1 min-w-0), so measuring it
    // never feeds back. Measured in EVERY state: while collapsed it reflects the
    // reduced padding/gaps + the collapsed chrome, giving the tabs the reclaimed
    // room. (Reactive skips no-op writes, so a steady state costs nothing.)
    if (els.tabsNav) metrics.tabRegionW = Math.round(els.tabsNav.clientWidth)
    const first = !measured.value
    if (first || appliedStage.value === 0) seed()
    if (first) measured.value = true
  }

  // The nav reports itself from the strip's onMounted, which runs BEFORE the header's
  // (a child mounts first), so either side may be the one that finds the observer.
  function observeNav() {
    if (!observer || els.tabsNav === observedNav) return
    if (observedNav) observer.unobserve(observedNav)
    observedNav = els.tabsNav
    if (observedNav) observer.observe(observedNav)
  }

  // --- Public surface --------------------------------------------------------
  function registerHeaderEl(el: HTMLElement) {
    headerEl = el
    measure()
    if (typeof ResizeObserver !== 'undefined' && !observer) {
      observer = new ResizeObserver(scheduleMeasure)
      observer.observe(el)
    }
    observeNav()
    return () => {
      observer?.disconnect()
      observer = null
      observedNav = null
      if (rafId != null) { cancelAnimationFrame(rafId); rafId = null }
      headerEl = null
    }
  }

  function reportChromeEls(next: Partial<ChromeEls>) {
    Object.assign(els, next)
    observeNav()
    scheduleMeasure()
  }

  function reportTabWidths(map: Map<string, number>) {
    // Replace (not mutate) so the tabLayout computed re-runs.
    tabWidths.value = new Map(map)
  }

  function reportTabCompactWidths(map: Map<string, number>) {
    tabCompactWidths.value = new Map(map)
  }

  function lock() { interactionLock.value++ }
  function unlock() { interactionLock.value = Math.max(0, interactionLock.value - 1) }

  function cancelStageRelease() {
    if (stageReleaseTimer != null) {
      clearTimeout(stageReleaseTimer)
      stageReleaseTimer = null
    }
  }

  function releaseNextStage(target: number) {
    // The chain owns the handle only until it runs; clearing it here is what lets
    // flushStagePlan re-arm the chain afterwards. Leaving a spent handle behind
    // would make every later "the header widened" decision return early — the
    // chrome would then stay collapsed for the rest of the session.
    stageReleaseTimer = null
    if (interactionLock.value > 0) return
    if (appliedStage.value <= target) {
      appliedTabLayout.value = rawTabLayout.value
      return
    }
    appliedStage.value = appliedStage.value - 1
    appliedTabLayout.value = rawTabLayout.value
    scheduleMeasure()
    if (appliedStage.value > target) {
      stageReleaseTimer = setTimeout(() => releaseNextStage(target), STAGE_RELEASE_MS)
    }
  }

  function flushStagePlan() {
    if (interactionLock.value > 0) return

    const wantStage = rawStage.value
    const cur = appliedStage.value

    if (wantStage > cur) {
      cancelStageRelease()
      appliedStage.value = wantStage
      appliedTabLayout.value = rawTabLayout.value
      return
    }

    if (wantStage < cur) {
      if (stageReleaseTimer != null) return
      releaseNextStage(wantStage)
      return
    }

    appliedTabLayout.value = rawTabLayout.value
  }

  // Apply the raw plan to what we render — but freeze while an interaction holds
  // the lock (so an open popover's anchor never unmounts under the pointer). When
  // the header widens, collapse stages release one step at a time (see above).
  const scope = effectScope(true)
  scope.run(() => {
    watch([rawStage, rawTabLayout, interactionLock], flushStagePlan, { immediate: true })

    // When the stage toggles, the collapsed/expanded chrome + tightened padding
    // change the nav's width (but not the header's), so re-measure the tab region
    // once the DOM has settled.
    watch(appliedStage, () => scheduleMeasure())

    // Re-seed the expanded decision metrics when the content that determines them
    // changes (appearance, panel count, screen count). Never on resize.
    // effectivePrefs, not prefs: an entitlement change (sign-in, upgrade, lapse)
    // can swap the brand element without any pref edit, and that changes widths.
    watch(effectivePrefs, () => scheduleMeasure(), { deep: true })
    watch(() => visiblePanels.value.length, () => scheduleMeasure())
    watch(() => headerItems.value.length, () => scheduleMeasure())
    // Flipping the label mode changes every tab's rendered width.
    watch(labelMode, () => scheduleMeasure())
  })

  return {
    measured,
    compact: computed(() => appliedStage.value >= 1),
    sidebarCollapsed: computed(() => appliedStage.value >= 2),
    brandMode: computed<LogoMode>(() =>
      appliedStage.value >= 1 && effectivePrefs.value.logo === 'full' ? 'short' : effectivePrefs.value.logo
    ),
    tabLayout: computed(() => appliedTabLayout.value),
    registerHeaderEl,
    reportChromeEls,
    reportTabWidths,
    reportTabCompactWidths,
    lock,
    unlock
  }
}

// Cheap, all-expanded stub for SSR / non-browser: renders identical to the live
// singleton's first (unmeasured) frame, so hydration matches.
function serverStub(): HeaderResponsiveApi {
  const { effectivePrefs } = useAppearance()
  const { dashboards, workspaces } = useDashboards()
  const { workspacesInHeader } = useChromeLayout()
  return {
    measured: ref(false),
    compact: computed(() => false),
    sidebarCollapsed: computed(() => false),
    brandMode: computed<LogoMode>(() => effectivePrefs.value.logo),
    tabLayout: computed(() => ({
      visibleIds: (workspacesInHeader.value ? workspaces.value : dashboards.value).map(d => d.id),
      overflowIds: [],
      showOverflow: false,
      iconOnly: false
    })),
    registerHeaderEl: () => () => {},
    reportChromeEls: () => {},
    reportTabWidths: () => {},
    reportTabCompactWidths: () => {},
    lock: () => {},
    unlock: () => {}
  }
}

export function useHeaderResponsive(): HeaderResponsiveApi {
  if (import.meta.server) return serverStub()
  if (!singleton) singleton = build()
  return singleton
}
