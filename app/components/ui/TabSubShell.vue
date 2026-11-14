<script setup lang="ts">
// Stroke shell for panel sub-tabs — one SVG path draws the accent-dodge outline
// (top, sides, and bottom fillets). A CSS border fillet can't stay smooth at lg/xl
// because the sub-header's straight rule still runs through the scoop; the path
// replaces that segment so the join is a single continuous stroke.
import { localFrame } from '~/utils/localRect'

const props = defineProps<{ active?: boolean }>()

const shellEl = ref<HTMLElement | null>(null)
const probeEl = ref<HTMLElement | null>(null)
const width = ref(0)
const height = ref(0)
const radius = ref(0)

function measure() {
  const shell = shellEl.value
  if (!shell) return
  // Same CSS-zoom trap as UiChromeAccent: getBoundingClientRect is visual, the
  // overlay SVG draws in layout pixels. localFrame maps one onto the other.
  const { width: w, height: h, len } = localFrame(shell)
  width.value = w
  height.value = h
  radius.value = len(probeEl.value?.getBoundingClientRect().width ?? 0)
}

/** Continuous open path: left fillet → left → top → right → right fillet. */
const pathD = computed(() => {
  const w = width.value
  const h = height.value
  let r = radius.value
  if (w <= 0 || h <= 0 || r <= 0) return ''
  // Keep fillets inside the tab box so top corners and scoops never collide.
  r = Math.min(r, h / 2, w / 2)
  // Baseline on the mid-line of the 1px sub-header rule (shell overlaps it by inset).
  const y = h - 0.5
  return [
    `M${-r},${y}`,
    `A${r},${r} 0 0 1 0,${y - r}`,
    `L0,${r}`,
    `A${r},${r} 0 0 1 ${r},0`,
    `L${w - r},0`,
    `A${r},${r} 0 0 1 ${w},${r}`,
    `L${w},${y - r}`,
    `A${r},${r} 0 0 1 ${w + r},${y}`
  ].join(' ')
})

/** Cover strip hides the sub-header rule under the tab + fillet span.
 *
 *  It reaches a pixel ABOVE the rule's layout box. The browser snaps that 1px border
 *  to a whole device pixel — at a fractional zoom or devicePixelRatio, up to half a
 *  pixel higher than where layout puts it — while this strip is drawn where layout
 *  says, antialiased. Starting it exactly on the rule left the snapped row's top
 *  sliver showing: a faint line inside each fillet, both ends of the selected tab.
 *  The extra pixel lies under the fillets' arcs, which stroke over it. */
const cover = computed(() => {
  const w = width.value
  const h = height.value
  let r = radius.value
  if (w <= 0 || h <= 0 || r <= 0) return null
  r = Math.min(r, h / 2, w / 2)
  return { x: -r, y: h - 2, width: w + 2 * r, height: 3 }
})

let ro: ResizeObserver | null = null

onMounted(() => {
  // No rect read at mount where there is an observer: the observer reports the first
  // size right after the browser's own layout, whereas a read here forces one — and
  // these shells mount by the dozen, inside panels warming up behind the splash and
  // inside a panel's content on its first open (measured: 150ms of a Marketplace open).
  if (!import.meta.client || typeof ResizeObserver === 'undefined') { measure(); return }
  ro = new ResizeObserver(() => measure())
  if (shellEl.value) ro.observe(shellEl.value)
  // Theme radius changes the probe's used width without resizing the shell.
  if (probeEl.value) ro.observe(probeEl.value)
})

watch(() => props.active, () => nextTick(measure))

onBeforeUnmount(() => {
  ro?.disconnect()
  ro = null
})
</script>

<template>
  <span
    ref="shellEl"
    class="chrome-tab-sub-shell"
    :class="active ? 'chrome-tab-sub-shell--active' : ''"
  >
    <!-- Resolves --nexow-chrome-tab-radius to px for the path; never painted. -->
    <i ref="probeEl" class="chrome-tab-sub-radius" aria-hidden="true" />
    <slot />
    <!-- Stroke above the slot so the outline isn't covered by the button face;
         shell z-index keeps the whole active tab above neighbour hover fills. -->
    <svg
      v-if="active && pathD && cover"
      class="chrome-tab-sub-stroke"
      aria-hidden="true"
    >
      <rect
        :x="cover.x"
        :y="cover.y"
        :width="cover.width"
        :height="cover.height"
        class="chrome-tab-sub-stroke-cover"
      />
      <path
        class="chrome-tab-sub-stroke-path"
        fill="none"
        :d="pathD"
      />
    </svg>
  </span>
</template>
