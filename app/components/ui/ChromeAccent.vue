<script setup lang="ts">
// The chrome's accent rule, stroked over the whole app column. See useChromeAccent
// for the shape of the line and why it is one path rather than a piece per bar.
//
// It measures the chrome rather than being told about it: the active tab moves for a
// dozen reasons (reorder, rename, overflow, a compact header, a workspace added, a
// bar sliding out under auto-hide) and re-deriving those here would mean re-deriving
// them wrong. Live rects also mean a sliding bar drags its part of the line along
// with it, since getBoundingClientRect already has the transform folded in.

import { chromeAccentPath, chromeAccentBeamPath, useChromeAccentBeam, type ChromeGeo } from '~/composables/ui-chrome/useChromeAccent'

const { railOpen, railAutoHide } = useWorkspaceRail()
const { openPanelsWidth } = usePanelBehavior()
const railDocked = computed(() => railOpen.value && !railAutoHide.value)

const rootEl = ref<HTMLElement | null>(null)
const svgEl = ref<SVGSVGElement | null>(null)
const beamEl = ref<SVGPathElement | null>(null)
const radiusEl = ref<HTMLElement | null>(null)

const geo = ref<ChromeGeo | null>(null)
const length = ref(0)

const d = computed(() => (geo.value ? chromeAccentPath(geo.value) : ''))
// The comet's longer run: the rule plus the open panel stack's borders.
const beamD = computed(() => (geo.value ? chromeAccentBeamPath(geo.value) : ''))
const { enabled: beamOn, vars: beamVars } = useChromeAccentBeam(length)

// ---- Measurement ----------------------------------------------------------
// The chrome animates (200ms bar slides, tab-width transitions), and observers only
// fire on the boxes they watch — not on a tab sliding within one. So every trigger
// opens a short settle window: re-measure each frame until the numbers stop moving,
// then stop. Cheap, and it tracks the whole transition rather than snapping to
// wherever things happened to be on its first frame.

function read(): boolean {
  const root = rootEl.value
  // Covers the whole workspace row; the app column and push panels are siblings.
  const host = root?.parentElement
  if (!root || !host) return false

  const box = host.getBoundingClientRect()
  const rel = (r: DOMRect) => ({
    left: r.left - box.left,
    right: r.right - box.left,
    top: r.top - box.top,
    bottom: r.bottom - box.top
  })

  const appColumn = host.querySelector('.chrome-app-column')
  const appBox = appColumn?.getBoundingClientRect()
  const appColumnWidth = appBox ? rel(appBox).right : box.width

  const headerRect = appColumn?.querySelector('.chrome-header')?.getBoundingClientRect()
  const railRect = appColumn?.querySelector('.chrome-rail')?.getBoundingClientRect()
  const squareRect = appColumn?.querySelector('.chrome-tab-rail--active')?.getBoundingClientRect()

  // Everything the main header's rule breaks around: the active screen tab at the
  // leading edge, and a tab per open panel toggle at the trailing one.
  const tabs = [...(appColumn?.querySelectorAll('.chrome-tab-screen--active, .chrome-tab-panel--active') ?? [])]
    .map((el) => {
      const r = rel(el.getBoundingClientRect())
      return { left: r.left, right: r.right, top: r.top }
    })

  // The open panel stack, as one box plus its title-bar rule. The panels keep
  // their own borders and the static rule stops at the app column — only the
  // beam continues across them, so this feeds chromeAccentBeamPath alone.
  // Any .chrome-panel-header works for the rule's y: closed panels clip their
  // fixed-width inner column but the title bar still lays out at full height.
  const stackEl = host.querySelector('.chrome-panel-stack')
  const stackRect = stackEl?.getBoundingClientRect()
  const panelHeadRect = stackEl?.querySelector('.chrome-panel-header')?.getBoundingClientRect()
  const panel = stackRect && stackRect.width > 0 && panelHeadRect
    ? { ...rel(stackRect), headerBottom: rel(panelHeadRect).bottom }
    : null

  const next: ChromeGeo = {
    width: box.width,
    height: box.height,
    appColumnWidth,
    headerBottom: headerRect ? rel(headerRect).bottom : null,
    rail: railRect && railOpen.value
      ? { right: rel(railRect).right, top: rel(railRect).top, bottom: rel(railRect).bottom }
      : null,
    railDocked: railDocked.value,
    square: squareRect
      ? { top: rel(squareRect).top, bottom: rel(squareRect).bottom, left: rel(squareRect).left }
      : null,
    tabs,
    panel,
    // The probe carries `width: var(--nexow-chrome-radius)`, so the theme's radius
    // arrives resolved to px whatever unit it was authored in.
    radius: radiusEl.value?.getBoundingClientRect().width ?? 0
  }

  const changed = JSON.stringify(next) !== JSON.stringify(geo.value)
  if (changed) geo.value = next
  return changed
}

/** getTotalLength() needs the new `d` flushed to the DOM, so this trails a tick. */
function measureLength() {
  length.value = beamEl.value?.getTotalLength?.() ?? 0
}

let rafId: number | null = null
let still = 0

function settle() {
  rafId = null
  still = read() ? 0 : still + 1
  if (still >= 2) { nextTick(measureLength); return }
  rafId = requestAnimationFrame(settle)
}

function scheduleMeasure() {
  still = 0
  if (rafId != null) return
  if (typeof requestAnimationFrame === 'undefined') { read(); nextTick(measureLength); return }
  rafId = requestAnimationFrame(settle)
}

let ro: ResizeObserver | null = null
let mo: MutationObserver | null = null

onMounted(() => {
  const host = rootEl.value?.parentElement
  if (!host) return

  scheduleMeasure()

  const appColumn = host.querySelector('.chrome-app-column')

  // Watch the bars and the push panel stack — the overlay lives in the row too,
  // and observing it would mean observing the beam's own style writes.
  const bars = [
    appColumn?.querySelector('.chrome-header'),
    appColumn?.querySelector('.chrome-rail'),
    host.querySelector('.chrome-panel-stack')
  ].filter((el): el is Element => !!el)

  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(scheduleMeasure)
    ro.observe(host)
    for (const bar of bars) ro.observe(bar)
  }
  // Catches what a ResizeObserver can't: the active class hopping to another tab,
  // tabs entering or leaving the overflow popover, a rename redrawing the row.
  if (typeof MutationObserver !== 'undefined') {
    mo = new MutationObserver(scheduleMeasure)
    for (const bar of bars) {
      mo.observe(bar, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['class', 'style']
      })
    }
  }
})

onBeforeUnmount(() => {
  ro?.disconnect()
  mo?.disconnect()
  if (rafId != null) cancelAnimationFrame(rafId)
})

watch([railDocked, openPanelsWidth], scheduleMeasure)
</script>

<template>
  <div ref="rootEl" class="chrome-accent" aria-hidden="true">
    <!-- Resolves the theme radius to px for the arcs; never painted. -->
    <i ref="radiusEl" class="chrome-accent__radius" />

    <svg ref="svgEl" class="chrome-accent__svg" focusable="false">
      <path class="chrome-accent__rule" :d="d" />

      <!-- The comet's full run (rule + panel legs); never painted, only measured. -->
      <path ref="beamEl" class="chrome-accent__measure" :d="beamD" />

      <template v-if="beamOn">
        <path class="chrome-accent__beam chrome-accent__beam--tail" :d="beamD" :style="beamVars" />
        <path class="chrome-accent__beam chrome-accent__beam--core" :d="beamD" :style="beamVars" />
      </template>
    </svg>
  </div>
</template>
