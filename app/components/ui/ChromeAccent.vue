<script setup lang="ts">
// The chrome's accent rule, stroked over the whole app column. See useChromeAccent
// for the shape of the line and why it is one path rather than a piece per bar.
//
// It measures the chrome rather than being told about it: the active tab moves for a
// dozen reasons (reorder, rename, overflow, a compact header, a workspace added, a
// bar sliding out under auto-hide) and re-deriving those here would mean re-deriving
// them wrong. Live rects also mean a sliding bar drags its part of the line along
// with it, since getBoundingClientRect already has the transform folded in.
// A bar that has left does not: auto-hide parks its edge on the overlay boundary,
// and a 1px stroke centered there (plus the beam) stays on screen. HeaderBar and
// WorkspaceRail report when the bar is actually shown, and an edge that close to
// the boundary is treated as gone either way.
// CSS zoom (Ctrl+/−) is stripped back out via localFrame so those rects land in
// the overlay SVG's layout-pixel space rather than drifting as the page scales.

import { chromeAccentPath, chromeAccentLegs, useChromeAccentBeam, type ChromeGeo } from '~/composables/ui-chrome/useChromeAccent'
import { localFrame } from '~/utils/localRect'
import { bootSplashUp, whenBootWidgetsSettled } from '~/widgets/bootGate'

const { railOpen, railAutoHide, shown: railShown } = useWorkspaceRail()
const { shown: headerShown } = useHeaderChrome()
const { openPanelsWidth, overlayActive } = usePanelBehavior()
const { zoom: uiZoom } = useUiZoom()
const railDocked = computed(() => railOpen.value && !railAutoHide.value)

const rootEl = ref<HTMLElement | null>(null)
const svgEl = ref<SVGSVGElement | null>(null)
const ruleEl = ref<SVGPathElement | null>(null)
const junctionEl = ref<SVGPathElement | null>(null)
const radiusEl = ref<HTMLElement | null>(null)

const geo = ref<ChromeGeo | null>(null)
const length = ref(0)
const junction = ref(0)

const d = computed(() => (geo.value ? chromeAccentPath(geo.value) : ''))
// The same rule, cut off where it meets the panel stack. Only needed while the rule
// runs ON across the panels (push mode) — otherwise the junction IS its end. It is
// never painted; its length is the beat the legs branch off on, and measuring it is
// the only exact way to get that, since the arcs make the run un-sum-able by hand.
const junctionD = computed(() =>
  geo.value?.panel?.docked ? chromeAccentPath({ ...geo.value, panel: null }) : ''
)
// The open panel stack's borders — extra runs for the beam only, phased so the
// light splits into them the moment it reaches the junction.
const legs = computed(() => (geo.value ? chromeAccentLegs(geo.value) : []))
const { enabled: beamOn, vars: beamVars, legVars } = useChromeAccentBeam(length, legs, junction)

// ---- Measurement ----------------------------------------------------------
// The chrome animates (200ms bar slides, tab-width transitions), and observers only
// fire on the boxes they watch — not on a tab sliding within one. So every trigger
// opens a short settle window: re-measure each frame until the numbers stop moving,
// then stop. Cheap, and it tracks the whole transition rather than snapping to
// wherever things happened to be on its first frame.

/** A bar edge this close to the overlay boundary still paints: the rule is inset
 *  half a pixel and the beam is 4px wide. Auto-hide parks the bar exactly there. */
const ON_STAGE_PX = 4
function onStage(edge: number): boolean {
  return edge > ON_STAGE_PX
}

function read(): boolean {
  const root = rootEl.value
  // Covers the whole workspace row; the app column and push panels are siblings.
  const host = root?.parentElement
  if (!root || !(host instanceof HTMLElement)) return false

  // Layout pixels, not getBoundingClientRect: CSS zoom (Ctrl+/−) inflates the
  // latter, and the overlay SVG's user space does not follow. localFrame undoes
  // that scale so a tab at layout x=80 is still drawn at 80 after a zoom.
  const { width, height, rel, len } = localFrame(host)

  const appColumn = host.querySelector('.chrome-app-column')
  const appBox = appColumn?.getBoundingClientRect()
  const appColumnWidth = appBox ? rel(appBox).right : width

  const headerRect = appColumn?.querySelector('.chrome-header')?.getBoundingClientRect()
  const railRect = appColumn?.querySelector('.chrome-rail')?.getBoundingClientRect()
  const headerBox = headerRect ? rel(headerRect) : null
  const railBox = railRect && railOpen.value ? rel(railRect) : null
  const squareRect = appColumn?.querySelector('.chrome-tab-rail--active')?.getBoundingClientRect()

  // Everything the main header's rule breaks around: the active screen tab at the
  // leading edge, and a tab per open panel toggle at the trailing one.
  const tabs = [...(appColumn?.querySelectorAll('.chrome-tab-screen--active, .chrome-tab-panel--active') ?? [])]
    .map((el) => {
      const r = rel(el.getBoundingClientRect())
      return { left: r.left, right: r.right, top: r.top }
    })

  // The open panel stack, as one box plus its title-bar rule. Docked, that rule is
  // the header's own line carried on and the static rule runs across it, dipping
  // around the tabs hung under it; overlaid, the panels stroke their own borders
  // and only the beam continues, so this feeds chromeAccentLegs alone.
  const stackEl = host.querySelector('.chrome-panel-stack')
  const stackRect = stackEl?.getBoundingClientRect()

  // The stack's own children ARE the panel columns. A CLOSED panel is a 0-wide
  // column that still lays its fixed-width inner column out (clipped), so measuring
  // by selector alone would hand back chrome nobody can see — and a MAXIMIZED one
  // has been lifted out to a sheet the accent passes behind entirely.
  const columns = [...(stackEl?.children ?? [])].filter(
    el => el.getBoundingClientRect().width > 0
      && !el.classList.contains('chrome-panel-backdrop')
      && !el.querySelector('.chrome-panel-expanded')
  )

  const panelHeadRect = columns[0]?.querySelector('.chrome-panel-header')?.getBoundingClientRect()

  // Only rows marked flush under a title bar hang from the rule (see UiPanelTabs) —
  // a panel that puts anything between the two keeps a rule of its own. Checked
  // against that panel's actual title bar as well as taken on trust: a row that has
  // since grown something above it gets no dodge, rather than the line being slashed
  // down through whatever is now in the way.
  const panelTabs = columns.flatMap((col) => {
    const head = col.querySelector('.chrome-panel-header')?.getBoundingClientRect()
    if (!head) return []
    const rule = rel(head).bottom
    return [...col.querySelectorAll('.chrome-panel-subheader--flush .chrome-tab-sub-shell--active')]
      .map(el => rel(el.getBoundingClientRect()))
      .filter(r => Math.abs(r.top - rule) <= 2)
      .map(r => ({ left: r.left, right: r.right, bottom: r.bottom }))
  })

  const panel = stackRect && stackRect.width > 0 && panelHeadRect
    ? {
        ...rel(stackRect),
        headerBottom: rel(panelHeadRect).bottom,
        docked: !overlayActive.value,
        tabs: panelTabs
      }
    : null

  const next: ChromeGeo = {
    width,
    height,
    appColumnWidth,
    // Shown, and far enough inside the overlay that the stroke is not sitting on
    // the clip edge. Auto-hide leaves the element mounted, translated just off.
    headerBottom: headerShown.value && headerBox && onStage(headerBox.bottom) ? headerBox.bottom : null,
    rail: railShown.value && railBox && onStage(railBox.right)
      ? { right: railBox.right, top: railBox.top, bottom: railBox.bottom }
      : null,
    railDocked: railDocked.value,
    square: squareRect
      ? { top: rel(squareRect).top, bottom: rel(squareRect).bottom, left: rel(squareRect).left }
      : null,
    tabs,
    panel,
    // The probe carries `width: var(--nexow-chrome-radius)`, so the theme's radius
    // arrives resolved to px whatever unit it was authored in.
    radius: len(radiusEl.value?.getBoundingClientRect().width ?? 0)
  }

  const changed = JSON.stringify(next) !== JSON.stringify(geo.value)
  if (changed) geo.value = next
  return changed
}

/** getTotalLength() needs the new `d` flushed to the DOM, so this trails a tick. */
function measureLength() {
  length.value = ruleEl.value?.getTotalLength?.() ?? 0
  junction.value = junctionD.value ? (junctionEl.value?.getTotalLength?.() ?? 0) : length.value
}

let rafId: number | null = null
let still = 0

function settle() {
  rafId = null
  still = read() ? 0 : still + 1
  if (still >= 2) { nextTick(measureLength); return }
  rafId = requestAnimationFrame(settle)
}

// Nothing is measured while the boot splash is up. Every mutation the boot makes to
// the bars restarted the settle loop, and each of its reads forced a layout of a
// document still being built — measured on a cold boot, the single largest script
// cost of the whole start-up, for a line nobody could see under the splash. One
// measurement follows the gate (bounded: it gives up on a stalled widget).
let bootDone = !import.meta.client || !bootSplashUp()
if (!bootDone) {
  void whenBootWidgetsSettled().then(() => { bootDone = true; scheduleMeasure() })
}
let trailTimer: ReturnType<typeof setTimeout> | null = null

function kick() {
  still = 0
  if (!bootDone && import.meta.client) return
  if (rafId != null) return
  if (typeof requestAnimationFrame === 'undefined') { read(); nextTick(measureLength); return }
  rafId = requestAnimationFrame(settle)
}

function scheduleMeasure() {
  kick()
  // The hide/show transition is 200ms. The first frames can still report the
  // pre-transition box, and two unchanged frames would end the settle before the
  // bar has moved — leaving the stroke where the bar used to be. One more read
  // after the slide has finished catches that.
  if (!import.meta.client || !bootDone) return
  if (trailTimer) clearTimeout(trailTimer)
  trailTimer = setTimeout(() => { trailTimer = null; kick() }, 280)
}

/** Could this mutation have moved anything read() measures inside the panel stack?
 *  Only the stack itself, a column arriving or leaving, and the two bits of panel
 *  chrome the rule breaks around. Everything else in there is panel BODY. */
function movesTheRule(target: Node | null, stack: Element): boolean {
  const el = target instanceof Element ? target : target?.parentElement ?? null
  if (!el) return false
  if (el === stack || el.parentElement === stack) return true
  return !!el.closest('.chrome-panel-header, .chrome-panel-subheader')
}

let ro: ResizeObserver | null = null
let mo: MutationObserver | null = null
let stackMo: MutationObserver | null = null

onMounted(() => {
  const host = rootEl.value?.parentElement
  if (!host) return

  scheduleMeasure()

  const appColumn = host.querySelector('.chrome-app-column')

  // Watch the bars and the push panel stack — the overlay lives in the row too,
  // and observing it would mean observing the beam's own style writes.
  const stack = host.querySelector('.chrome-panel-stack')
  const bars = [
    appColumn?.querySelector('.chrome-header'),
    appColumn?.querySelector('.chrome-rail'),
    stack
  ].filter((el): el is Element => !!el)

  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(scheduleMeasure)
    ro.observe(host)
    for (const bar of bars) ro.observe(bar)
  }
  // Catches what a ResizeObserver can't: the active class hopping to another tab,
  // tabs entering or leaving the overflow popover, a rename redrawing the row.
  //
  // The BARS are small and every mutation in them is one of those, so they are watched
  // whole. The PANEL STACK is not: it is the root of every open panel's content, and
  // read() only ever queries three things inside it — the stack box, each column's
  // `.chrome-panel-header`, and the flush subheader's active tab. A streaming token, a
  // chart tick or a list re-render cannot move any of them, yet every one of them used
  // to restart the rAF settle loop below (~20-40 getBoundingClientRect per frame until
  // two frames agree). With a placeholder rotating on a 3s timer inside the always-
  // mounted Copilot tab, that ran forever behind a panel nobody had opened.
  if (typeof MutationObserver !== 'undefined') {
    mo = new MutationObserver(scheduleMeasure)
    for (const bar of bars) {
      if (bar === stack) continue
      mo.observe(bar, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['class', 'style']
      })
    }
    if (stack) {
      // Only LIVE panels are watched deeply. A dormant (closed, content-visibility:
      // hidden) panel cannot move the rule, yet observing the whole stack's subtree
      // delivered every node and every class/style write of every panel warming up
      // behind the boot — hundreds of thousands of records, 750ms of this callback in
      // one task on a production boot trace, and a restart of the settle loop (three
      // forced layouts) per batch. The stack itself is watched shallowly. A panel
      // mounting or leaving is observed on its own; flipping its dormant class
      // replaces that one watch. Neither walks the panels already being watched —
      // the warm-up mounts thirteen dormant panels, one per idle slice, and a full
      // disconnect-and-rewire on each of them repeated work the settle-loop guard
      // had already decided not to do.
      stackMo = new MutationObserver((records) => {
        const panelMo = stackMo
        if (!panelMo) return
        let measure = false
        for (const r of records) {
          if (r.target === stack) {
            // A panel mounting or unmounting. A dormant one changes nothing on the rule —
            // and the warm-up mounts thirteen of them, each of which used to restart
            // the settle loop below (measured: ~180ms of rect reads per boot, plus the
            // style pass each read forced on the half-built document).
            if (r.type !== 'childList') { measure = true; continue }
            const added = new Set<Node>(r.addedNodes)
            // A MutationObserver has no per-node unobserve: a detached panel simply
            // stops producing records (calling the non-existent method threw inside
            // this callback and skipped the measure for every unmount).
            for (const n of r.removedNodes) {
              if (!(n instanceof Element) || added.has(n)) continue
              if (!n.classList.contains('chrome-panel-dormant')) measure = true
            }
            for (const n of r.addedNodes) {
              if (!(n instanceof Element)) continue
              panelMo.observe(n, panelObserveOptions(n))
              if (!n.classList.contains('chrome-panel-dormant')) measure = true
            }
            continue
          }
          if (r.target.parentElement === stack && r.type === 'attributes') {
            const el = r.target as Element
            const dormantNow = el.classList.contains('chrome-panel-dormant')
            const dormantBefore = r.attributeName === 'class'
              ? (r.oldValue ?? '').split(/\s+/).includes('chrome-panel-dormant')
              : dormantNow
            // observe() replaces the options on a node already watched, so a
            // dormancy flip swaps shallow for deep (or back) without disconnecting
            // every other panel.
            if (dormantBefore !== dormantNow) panelMo.observe(el, panelObserveOptions(el))
            if (!dormantNow || dormantBefore !== dormantNow) measure = true
            continue
          }
          if (movesTheRule(r.target, stack)) { measure = true; break }
        }
        if (measure) scheduleMeasure()
      })
      watchLivePanels(stack)
    }
  }
})

/** Shallow while dormant (the class flip back to live is all that can move the rule),
 *  deep once the panel is open. */
function panelObserveOptions(panel: Element): MutationObserverInit {
  return panel.classList.contains('chrome-panel-dormant')
    ? { attributes: true, attributeOldValue: true, attributeFilter: ['class', 'style'] }
    : { subtree: true, childList: true, attributes: true, attributeOldValue: true, attributeFilter: ['class', 'style'] }
}

/** Watch the stack shallowly, plus the subtree of every panel that is not dormant.
 *  Initial wiring only — later mounts observe the new node on their own. */
function watchLivePanels(stack: Element) {
  const mo = stackMo
  if (!mo) return
  mo.disconnect()
  mo.observe(stack, { childList: true, attributes: true, attributeFilter: ['class', 'style'] })
  for (const panel of stack.children) mo.observe(panel, panelObserveOptions(panel))
}

onBeforeUnmount(() => {
  ro?.disconnect()
  mo?.disconnect()
  stackMo?.disconnect()
  if (rafId != null) cancelAnimationFrame(rafId)
  if (trailTimer) clearTimeout(trailTimer)
})

watch([railDocked, openPanelsWidth, overlayActive, uiZoom, headerShown, railShown], scheduleMeasure)
</script>

<template>
  <div ref="rootEl" class="chrome-accent" aria-hidden="true">
    <!-- Resolves the theme radius to px for the arcs; never painted. -->
    <i ref="radiusEl" class="chrome-accent__radius" />

    <svg ref="svgEl" class="chrome-accent__svg" focusable="false">
      <path ref="ruleEl" class="chrome-accent__rule" :d="d" />

      <!-- The rule cut off at the panel stack; measured, never painted. -->
      <path v-if="junctionD" ref="junctionEl" class="chrome-accent__probe" :d="junctionD" />

      <!-- Keyed on the leg count: the junction handoff relies on every dash
           sharing one animation start frame, so legs appearing or vanishing
           mid-cycle remount the whole group rather than joining out of phase. -->
      <g v-if="beamOn" :key="legs.length">
        <path class="chrome-accent__beam chrome-accent__beam--tail" :d="d" :style="beamVars" />
        <path class="chrome-accent__beam chrome-accent__beam--core" :d="d" :style="beamVars" />
        <template v-for="(leg, i) in legs" :key="i">
          <path class="chrome-accent__beam chrome-accent__beam--tail" :d="leg.d" :style="legVars" />
          <path class="chrome-accent__beam chrome-accent__beam--core" :d="leg.d" :style="legVars" />
        </template>
      </g>
    </svg>
  </div>
</template>
