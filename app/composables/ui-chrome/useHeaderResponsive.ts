// useHeaderResponsive — the single source of truth for the header's responsive /
// overflow behaviour. One hand-rolled ResizeObserver watches the <header> root and
// drives a STAGED, priority-ordered degradation as the header narrows:
//   stage 1 — the sidebar panel buttons collapse to a single trigger + popover;
//   stage 2 — the full wordmark renders as the square icon (view only — it never
//             mutates the saved Appearance `logo` pref);
//   then    — only once even a fully-collapsed chrome can't fit them, the screen
//             tabs overflow into a "+N" popover.
// The floating toolbar is independent of this system (users can dock it and
// show/hide tools themselves). The chrome is always sacrificed (sidebar → logo)
// BEFORE the tabs, so every screen tab stays visible as long as possible. While
// any stage is active the header's own padding + gaps tighten to reclaim more
// space.
//
// Two width sources, kept deliberately separate to avoid a ResizeObserver feedback
// loop:
//   1. The STAGE DECISION is arithmetic: from `available` (= clientWidth − the
//      *expanded* padding, snapshotted while expanded) and the per-group collapse
//      savings (also snapshotted while expanded), it computes the minimum number of
//      collapse stages needed to fit all tabs. clientWidth is the header's
//      padding-box and is fixed by `absolute inset-x-0`, so it is invariant to the
//      padding/gap we shrink when collapsed — the decision can never change the
//      number it was decided from.
//   2. The TAB FIT uses the flex-1 nav's own live clientWidth. Because the nav is
//      flex-1 + min-w-0, its width is set by its siblings (the chrome) and is
//      independent of how many tabs we put inside it, so measuring it and then
//      changing the tab count never feeds back.
//
// Measurement is client only; on the server (and before the first measure)
// everything renders fully expanded, byte-identical to the pre-feature markup, so
// there is no hydration flash. Follows the module-singleton pattern of
// useToolbar/usePersistedState and the ResizeObserver teardown of DashboardCanvas.

import type { LogoMode } from '~/composables/settings/useAppearance'
import { useScreenTabLabels } from '~/composables/ui-chrome/useScreenTabLabels'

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
  /** Stage 1: the sidebar panel buttons are collapsed to a popover. */
  sidebarCollapsed: ComputedRef<boolean>
  /** The brand variant to render (downgrades full→short at stage 2). */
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

let singleton: HeaderResponsiveApi | null = null

function build(): HeaderResponsiveApi {
  const { dashboards, activeId } = useDashboards()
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
    // Width reclaimed by each collapse stage, snapshotted while expanded so the
    // decision stays internally consistent with expandedChromeW.
    saveSidebar: 0,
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
    visibleIds: dashboards.value.map(d => d.id),
    overflowIds: [],
    showOverflow: false,
    iconOnly: false
  })

  // --- Non-reactive scratch (element handles, observer, rAF) -----------------
  let headerEl: HTMLElement | null = null
  const els: ChromeEls = { brand: null, sidebar: null, tabsNav: null }
  let observer: ResizeObserver | null = null
  let rafId: number | null = null
  let stageReleaseTimer: ReturnType<typeof setTimeout> | null = null

  // --- Derived thresholds ----------------------------------------------------
  // Padding-invariant content width for the stage decision (see file header).
  const available = computed(() => Math.max(0, metrics.clientW - metrics.padX))

  const fallbackTabW = computed(() => {
    const vals = [...tabWidths.value.values()]
    if (!vals.length) return 120
    const sorted = vals.slice().sort((a, b) => a - b)
    return sorted[Math.floor(sorted.length / 2)] ?? 120
  })

  // Width needed to show ALL tabs (no "+N" chip) plus the trailing add button.
  const tabsAllW = computed(() => {
    const ids = dashboards.value.map(d => d.id)
    if (!ids.length) return 0
    const gap = metrics.tabGapW
    let sum = metrics.addBtnW
    ids.forEach((id, i) => {
      sum += (tabWidths.value.get(id) ?? fallbackTabW.value) + (i ? gap : 0)
    })
    return sum
  })

  // Cumulative savings by stage: [none, +sidebar, +logo].
  function cumulativeSavings() {
    const s1 = metrics.saveSidebar
    const s2 = s1 + metrics.saveLogo
    return [0, s1, s2]
  }

  // Minimum collapse stage (0..2) that lets every tab fit at width `avail`. If even
  // a fully-collapsed chrome can't fit them all, returns 2 (collapse everything;
  // the tabs then overflow) — chrome is always sacrificed before the tabs.
  function stageFor(avail: number): number {
    if (avail <= 0 || metrics.expandedChromeW <= 0) return 0
    const region0 = avail - metrics.expandedChromeW
    const sav = cumulativeSavings()
    const need = tabsAllW.value
    for (let k = 0; k <= 2; k++) if (region0 + sav[k]! >= need) return k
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
    const active = activeId.value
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
    const order = dashboards.value.map(d => d.id)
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

  // Snapshot the padding-invariant decision metrics + per-stage savings from the
  // LIVE fully-expanded DOM. Only valid at stage 0 (every group expanded), so
  // callers gate on appliedStage === 0. While collapsed these stay frozen at their
  // last expanded values. Note the savings terms cancel the frozen group widths at
  // every collapsed stage (collapsedChromeW(k) uses mergedBtnW, not the group's
  // expanded width), so a panel-count change while collapsed only perturbs the
  // "expand fully" decision — which itself re-seeds on reaching stage 0, self-
  // healing in a frame. The rarer case — changing the logo pref to 'full' while
  // already collapsed on a narrow screen — is the one exception: saveLogo (a stage-2
  // term) doesn't cancel at stage 1, so the decision keeps believing the brand is
  // short and can leave the wordmark shown while tabs overflow, until the next
  // stage-0 visit (widening the window) re-seeds. Rare, self-healing; not worth the
  // incremental brand-width bookkeeping (re-measuring while collapsed would fold the
  // tightened compact padding/gap into the expanded reference).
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

    // One sm square button ≈ a merged trigger / the short logo.
    const firstBtn = els.sidebar?.querySelector('button') as HTMLElement | null
    const mergedBtnW = firstBtn ? Math.round(firstBtn.getBoundingClientRect().width) : 28
    const sidebarW = els.sidebar ? Math.round(els.sidebar.getBoundingClientRect().width) : 0
    const brandW = els.brand ? Math.round(els.brand.getBoundingClientRect().width) : 0
    // Savings mirror the render: the sidebar only merges at ≥2 panels and the
    // brand only downgrades from the full wordmark.
    metrics.saveSidebar = visiblePanels.value.length >= 2
      ? Math.max(0, sidebarW - mergedBtnW)
      : 0
    metrics.saveLogo = effectivePrefs.value.logo === 'full' ? Math.max(0, brandW - mergedBtnW) : 0

    const gap = parseFloat(getComputedStyle(els.tabsNav).columnGap)
    if (!Number.isNaN(gap)) metrics.tabGapW = gap
  }

  function measure() {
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

  // --- Public surface --------------------------------------------------------
  function registerHeaderEl(el: HTMLElement) {
    headerEl = el
    measure()
    if (typeof ResizeObserver !== 'undefined' && !observer) {
      observer = new ResizeObserver(scheduleMeasure)
      observer.observe(el)
    }
    return () => {
      observer?.disconnect()
      observer = null
      if (rafId != null) { cancelAnimationFrame(rafId); rafId = null }
      headerEl = null
    }
  }

  function reportChromeEls(next: Partial<ChromeEls>) {
    Object.assign(els, next)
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
    watch(() => dashboards.value.length, () => scheduleMeasure())
    // Flipping the label mode changes every tab's rendered width.
    watch(labelMode, () => scheduleMeasure())
  })

  return {
    measured,
    compact: computed(() => appliedStage.value >= 1),
    sidebarCollapsed: computed(() => appliedStage.value >= 1),
    // Reads the GATED prefs: 'account' is a paid brand mode, so an unentitled
    // account falls back to the built-in mark before the stage logic runs.
    brandMode: computed<LogoMode>(() =>
      appliedStage.value >= 2 && effectivePrefs.value.logo === 'full' ? 'short' : effectivePrefs.value.logo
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
  const { dashboards } = useDashboards()
  return {
    measured: ref(false),
    compact: computed(() => false),
    sidebarCollapsed: computed(() => false),
    brandMode: computed<LogoMode>(() => effectivePrefs.value.logo),
    tabLayout: computed(() => ({
      visibleIds: dashboards.value.map(d => d.id),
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
