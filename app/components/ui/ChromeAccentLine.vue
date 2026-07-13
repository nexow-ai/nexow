<script setup lang="ts">
// One half of the chrome accent rule (see useChromeAccent for the whole picture).
// Drops into a bar — the rail or the header — and strokes the line along that bar's
// trailing edge, breaking to dodge around whichever tab inside it is active. The
// comet that travels the line rides the same path.
//
// It measures the bar it was dropped into rather than being told the geometry: the
// active tab moves for a dozen reasons (reorder, rename, overflow, compact header,
// a workspace added) and re-deriving those here would mean re-deriving them wrong.

import { headerAccentPath, railAccentPath, useChromeAccent } from '~/composables/ui-chrome/useChromeAccent'

const props = withDefaults(defineProps<{
  /** Which half: the rail strokes bottom→top, the header left→right. */
  half: 'rail' | 'header'
  /** The active tab inside the bar — the line breaks to surround it. */
  tabSelector: string
  /** Where the header's line starts, so it meets the docked rail at the corner. */
  start?: number
  /** Whether this half carries the comet (the rail sits it out when undocked). */
  beam?: boolean
}>(), {
  start: 0,
  beam: true
})

const { railLength, headerLength, railWidth, enabled, railBeam, headerBeam, beamKey } = useChromeAccent()

const svgEl = ref<SVGSVGElement | null>(null)
const ruleEl = ref<SVGPathElement | null>(null)
const radiusEl = ref<HTMLElement | null>(null)

const bar = reactive({ w: 0, h: 0 })
const railTab = ref<{ top: number, bottom: number, left: number } | null>(null)
const headerTab = ref<{ left: number, right: number, top: number } | null>(null)
const radius = ref(0)

const d = computed(() =>
  props.half === 'rail'
    ? railAccentPath(bar, railTab.value, radius.value)
    : headerAccentPath(bar, headerTab.value, radius.value, props.start)
)

const beamVars = computed(() => (props.half === 'rail' ? railBeam.value : headerBeam.value))
const showBeam = computed(() => props.beam && enabled.value)

// ---- Measurement ----------------------------------------------------------
// The bar and its tabs are animated (200ms slides, tab-width transitions), and a
// ResizeObserver only fires on the boxes it watches — not on a tab sliding within
// one. So every trigger opens a short settle window: re-measure each frame until
// the numbers stop moving, then stop. Cheap, and it tracks the whole transition
// instead of snapping to wherever things happened to be on the first frame.

function readBar(): boolean {
  const el = svgEl.value
  const host = el?.parentElement
  if (!el || !host) return false

  const box = host.getBoundingClientRect()
  const tabEl = host.querySelector(props.tabSelector)
  const tab = tabEl?.getBoundingClientRect()

  let changed = bar.w !== box.width || bar.h !== box.height
  bar.w = box.width
  bar.h = box.height

  // The probe carries `width: var(--nexow-chrome-radius)`, so the theme's radius
  // arrives already resolved to px whatever unit it was authored in.
  const r = radiusEl.value?.getBoundingClientRect().width ?? 0
  changed ||= radius.value !== r
  radius.value = r

  if (props.half === 'rail') {
    const next = tab
      ? { top: tab.top - box.top, bottom: tab.bottom - box.top, left: tab.left - box.left }
      : null
    changed ||= JSON.stringify(next) !== JSON.stringify(railTab.value)
    railTab.value = next
    railWidth.value = box.width
  }
  else {
    const next = tab
      ? { left: tab.left - box.left, right: tab.right - box.left, top: tab.top - box.top }
      : null
    changed ||= JSON.stringify(next) !== JSON.stringify(headerTab.value)
    headerTab.value = next
  }

  return changed
}

/** Hand this half's stroked length to the shared comet clock. */
function reportLength() {
  const len = props.beam ? (ruleEl.value?.getTotalLength?.() ?? 0) : 0
  if (props.half === 'rail') railLength.value = len
  else headerLength.value = len
}

let rafId: number | null = null
let settleFrames = 0

function settle() {
  rafId = null
  const changed = readBar()
  settleFrames = changed ? 0 : settleFrames + 1
  // Two still frames means the transition has landed; re-measure the stroke then,
  // since getTotalLength() needs the new `d` to have been flushed to the DOM.
  if (settleFrames >= 2) {
    nextTick(reportLength)
    return
  }
  rafId = requestAnimationFrame(settle)
}

function scheduleMeasure() {
  settleFrames = 0
  if (rafId != null) return
  if (typeof requestAnimationFrame === 'undefined') { readBar(); nextTick(reportLength); return }
  rafId = requestAnimationFrame(settle)
}

let ro: ResizeObserver | null = null
let mo: MutationObserver | null = null

onMounted(() => {
  const host = svgEl.value?.parentElement
  if (!host) return

  scheduleMeasure()

  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(scheduleMeasure)
    ro.observe(host)
  }
  // Catches the things a ResizeObserver can't: the active class hopping to another
  // tab, tabs entering or leaving the overflow popover, a rename redrawing the row.
  if (typeof MutationObserver !== 'undefined') {
    mo = new MutationObserver(scheduleMeasure)
    mo.observe(host, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style'] })
  }
})

onBeforeUnmount(() => {
  ro?.disconnect()
  mo?.disconnect()
  if (rafId != null) cancelAnimationFrame(rafId)
  if (props.half === 'rail') railLength.value = 0
  else headerLength.value = 0
})

watch(() => [props.start, props.beam], scheduleMeasure)
</script>

<template>
  <!-- Resolves the theme radius to px for the arcs; never painted. -->
  <i ref="radiusEl" class="chrome-accent__radius" aria-hidden="true" />

  <svg ref="svgEl" class="chrome-accent" aria-hidden="true" focusable="false">
    <path ref="ruleEl" class="chrome-accent__rule" :d="d" />

    <template v-if="showBeam">
      <path :key="`tail-${beamKey}`" class="chrome-accent__beam chrome-accent__beam--tail" :d="d" :style="beamVars" />
      <path :key="`core-${beamKey}`" class="chrome-accent__beam chrome-accent__beam--core" :d="d" :style="beamVars" />
    </template>
  </svg>
</template>
