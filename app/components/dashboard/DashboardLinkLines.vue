<script setup lang="ts">
// The cosmetic SVG layer for the canvas: resting connection lines between wired
// widgets (drawn behind the boxes) plus the live line that follows the cursor
// while dragging from a widget's link port. Geometry is computed by DashboardCanvas
// and passed in; what this layer adds is the wire's DIRECTION (arrowheads at the
// end(s) it sends into) and its ACTIVITY — a pulse that runs along the line, toward
// the widget a delivery landed in, each time the wire carries something.
import type { WireLine } from '~/widgets/wireLines'
import { useWireActivity } from '~/composables/links/useWidgetBus'

const props = defineProps<{
  lines: WireLine[]
  dragLine: { x1: number, y1: number, x2: number, y2: number } | null
}>()

/** Arrowhead length and half-width, px. */
const HEAD = 7
const HALF = 3.5

/** A filled arrowhead whose tip is (tx, ty), pointing away from (fx, fy). */
function head(fx: number, fy: number, tx: number, ty: number): string {
  const len = Math.hypot(tx - fx, ty - fy) || 1
  const ux = (tx - fx) / len
  const uy = (ty - fy) / len
  const bx = tx - ux * HEAD
  const by = ty - uy * HEAD
  const r = (n: number) => Math.round(n * 10) / 10
  return `M${r(tx)} ${r(ty)}L${r(bx - uy * HALF)} ${r(by + ux * HALF)}L${r(bx + uy * HALF)} ${r(by - ux * HALF)}Z`
}

// Deliveries since this layer mounted: switching to a screen isn't news, and replaying
// its last pulse would show traffic that happened while nobody was looking.
const { wireActivity } = useWireActivity()
const mountedAt = Date.now()

/** The latest delivery on each drawn wire, as a pulse from the sending end. */
const pulses = computed(() => {
  const out: { key: string, x: number, y: number, dx: number, dy: number }[] = []
  for (const ln of props.lines) {
    const act = wireActivity.value.get(ln.id)
    if (!act || act.at < mountedAt) continue
    const intoTarget = act.widgetId === ln.targetId
    const [x, y, ex, ey] = intoTarget ? [ln.x1, ln.y1, ln.x2, ln.y2] : [ln.x2, ln.y2, ln.x1, ln.y1]
    // Keyed by delivery, so each new one restarts the animation and a geometry change
    // (a drag) mid-flight just moves it.
    out.push({ key: `${ln.id}:${act.at}`, x, y, dx: ex - x, dy: ey - y })
  }
  return out
})
</script>

<template>
  <!-- Resting connections sit behind widgets (z-0); the live drag line sits above
       them (z-40) so it's visible while routing. -->
  <svg
    v-if="lines.length"
    class="pointer-events-none absolute inset-0 z-0 h-full w-full overflow-visible text-primary"
  >
    <g v-for="ln in lines" :key="ln.id" :data-wire="ln.id">
      <line
        :x1="ln.x1"
        :y1="ln.y1"
        :x2="ln.x2"
        :y2="ln.y2"
        stroke="currentColor"
        :stroke-width="1.5"
        :stroke-opacity="ln.live ? 0.35 : 0.15"
        :stroke-dasharray="ln.live ? '0' : '4 4'"
      />
      <path
        v-if="ln.ab"
        data-head="b"
        :d="head(ln.x1, ln.y1, ln.x2, ln.y2)"
        fill="currentColor"
        fill-opacity="0.55"
      />
      <path
        v-if="ln.ba"
        data-head="a"
        :d="head(ln.x2, ln.y2, ln.x1, ln.y1)"
        fill="currentColor"
        fill-opacity="0.55"
      />
    </g>
    <circle
      v-for="p in pulses"
      :key="p.key"
      class="wire-pulse"
      :cx="p.x"
      :cy="p.y"
      r="3"
      fill="currentColor"
      :style="{ '--wire-dx': `${p.dx}px`, '--wire-dy': `${p.dy}px` }"
    />
  </svg>
  <svg
    v-if="dragLine"
    class="pointer-events-none absolute inset-0 z-40 h-full w-full overflow-visible text-primary"
  >
    <line
      :x1="dragLine.x1"
      :y1="dragLine.y1"
      :x2="dragLine.x2"
      :y2="dragLine.y2"
      stroke="currentColor"
      :stroke-width="2"
      :stroke-opacity="0.7"
      stroke-dasharray="5 4"
      stroke-linecap="round"
    />
    <circle :cx="dragLine.x2" :cy="dragLine.y2" r="3.5" fill="currentColor" />
  </svg>
</template>

<style scoped>
/* One-shot: a delivery travelling the wire toward the widget it landed in. Ends
   transparent and stays that way until the next delivery replaces it (keyed), so
   nothing animates on an idle canvas. */
.wire-pulse {
  opacity: 0;
  animation: wire-pulse 0.6s ease-out;
}

@keyframes wire-pulse {
  0% { transform: translate(0, 0); opacity: 0.95; }
  80% { opacity: 0.85; }
  100% { transform: translate(var(--wire-dx), var(--wire-dy)); opacity: 0; }
}

@keyframes wire-pulse-fade {
  0% { opacity: 0.9; }
  100% { opacity: 0; }
}

/* No travel under reduced motion: the dot appears at the receiving end and fades. */
@media (prefers-reduced-motion: reduce) {
  .wire-pulse {
    transform: translate(var(--wire-dx), var(--wire-dy));
    animation-name: wire-pulse-fade;
  }
}
</style>
