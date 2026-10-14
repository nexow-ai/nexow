<script setup lang="ts">
// One rolled scene from the random background library (~/utils/dashboard/
// chartScenes), rendered as animated SVG / CSS-3D. Purely decorative: the layer
// is pointer-transparent, aria-hidden, and every move is a CSS keyframe (no rAF,
// no timers). Hosts drop it absolutely under their content and tune opacity with a
// utility class; prefers-reduced-motion freezes every scene into a still.
//
// PAUSED WHEN NOBODY IS LOOKING. "CSS keyframe" is not the same as "free": these
// animate SVG geometry and paint attributes — `r`, `stroke-dashoffset`,
// `stroke-dasharray`, `fill-opacity`, transforms on SVG children — and none of those
// can be handed to the compositor. Every frame is a style recalc, a re-paint and a
// re-raster on the MAIN THREAD, forever, for every scene that exists. That is fine for
// the one you are looking at and ruinous across a workspace: off-screen screens stay
// mounted by design (the freeze model, see useWidgetsActive), so their empty widgets
// were each animating a chart nobody could see, permanently, alongside everything
// else the app was trying to do.
//
// So a scene animates only while it is actually in the viewport of a foregrounded tab.
// Paused via `animation-play-state`, not `display`, so it resumes mid-cycle with no
// flash and no layout work.
//
// The switch statement IS the library's renderer — one template branch per
// ChartSceneKind, geometry precomputed here in viewBox units (200×120).
import {
  rollChartScene,
  type ChartScene,
  type ChartSceneKind
} from '~/utils/dashboard/chartScenes'

import { useInViewport } from '~/composables/ui-chrome/useInViewport'
import { useChromeBusy, useChromeIdle } from '~/composables/ui-chrome/useChromeBusy'

const props = defineProps<{
  /** Force one chart kind (tests, curated hosts). Default: the whole library. */
  kind?: ChartSceneKind
  /** Pre-rolled scene — wins over `kind`. */
  scene?: ChartScene
}>()

// Rolled ONCE per mount, like EmptyHero's orbs — remounting redecorates.
const s: ChartScene = props.scene ?? rollChartScene(Math.random, props.kind)

const root = ref<HTMLElement | null>(null)
const onScreen = useInViewport(root)
// ...and not while the user is mid-gesture. Same reasoning as the viewport gate, one
// step further: a scene nobody is looking at costs nothing, and neither should one
// nobody is looking at BECAUSE they are busy dragging something else. Folded into the
// existing flag rather than added as a second global CSS rule, so there stays exactly
// one thing that decides whether a scene animates.
const busy = useChromeBusy()
// ...and at rest: a scene nobody has touched the app around for a while parks too, like
// every other infinite decoration (see useChromeBusy's idle clock). These are SVG
// attribute animations, repainted on the main thread every frame.
const idle = useChromeIdle()
const animating = computed(() => onScreen.value && !busy.value && !idle.value)

// ---- shared plot geometry (viewBox 200×120) --------------------------------
const W = 200
const H = 120
const PX = 16
const PY = 16
const plotW = W - PX * 2
const plotH = H - PY * 2
const xAt = (i: number, n: number) => PX + (n <= 1 ? plotW / 2 : (i * plotW) / (n - 1))
const yAt = (v: number) => H - PY - v * plotH

// candles
const candleStep = s.candles ? plotW / s.candles.length : 0
const candleW = Math.min(10, candleStep * 0.55)
const candleX = (i: number) => PX + candleStep * (i + 0.5)

// lines / ribbon point strings
function polyPoints(series: number[]): string {
  return series.map((v, i) => `${xAt(i, series.length).toFixed(1)},${yAt(v).toFixed(1)}`).join(' ')
}
function areaPath(series: number[]): string {
  const pts = series.map((v, i) => `${xAt(i, series.length).toFixed(1)} ${yAt(v).toFixed(1)}`)
  return `M ${PX} ${H - PY} L ${pts.join(' L ')} L ${W - PX} ${H - PY} Z`
}
const lastPoint = s.series?.[0]
  ? { x: xAt(s.series[0].length - 1, s.series[0].length), y: yAt(s.series[0][s.series[0].length - 1]!) }
  : null

// donut segments → dash geometry on a circle (r 34 at 100,60)
const DONUT_R = 34
const DONUT_C = 2 * Math.PI * DONUT_R
const donutSegs = (s.segments ?? []).reduce<{ len: number; start: number }[]>((acc, frac) => {
  const start = acc.length ? acc[acc.length - 1]!.start + acc[acc.length - 1]!.len : 0
  acc.push({ len: frac * DONUT_C, start })
  return acc
}, [])

// radar web (R 42 at 100,60)
const RADAR_R = 42
function radarPoint(k: number, n: number, val: number): string {
  const a = -Math.PI / 2 + (k * 2 * Math.PI) / n
  return `${(100 + RADAR_R * val * Math.cos(a)).toFixed(1)},${(60 + RADAR_R * val * Math.sin(a)).toFixed(1)}`
}
function radarRing(n: number, scale: number): string {
  return Array.from({ length: n }, (_, k) => radarPoint(k, n, scale)).join(' ')
}
const radarShape = s.values ? s.values.map((v, k) => radarPoint(k, s.values!.length, v)).join(' ') : ''

// heatmap cells
const heatCell = s.heat
  ? { w: plotW / s.heat.cols, h: plotH / s.heat.rows }
  : { w: 0, h: 0 }

// order-book depth: step path from mid (x 100) outward
function depthPath(levels: number[], dir: 1 | -1): string {
  const stepW = (plotW / 2) / levels.length
  let d = `M 100 ${H - PY}`
  let x = 100
  for (const v of levels) {
    d += ` V ${yAt(v).toFixed(1)}`
    x += dir * stepW
    d += ` H ${x.toFixed(1)}`
  }
  return `${d} V ${H - PY} Z`
}

// gauge: 240° arc, radius 40 at (100,78)
const GAUGE = { cx: 100, cy: 78, r: 40 }
function gaugePoint(deg: number, r = GAUGE.r): string {
  const a = (deg * Math.PI) / 180
  return `${(GAUGE.cx + r * Math.cos(a)).toFixed(1)} ${(GAUGE.cy - r * Math.sin(a)).toFixed(1)}`
}
const gaugeTrack = `M ${gaugePoint(210)} A ${GAUGE.r} ${GAUGE.r} 0 1 1 ${gaugePoint(-30)}`
const gaugeSweepDeg = (s.value ?? 0) * 240
const gaugeTicks = Array.from({ length: 7 }, (_, i) => 210 - i * 40)

// isometric bar grid: columns sorted back→front so nearer ones paint on top
const ISO = { hw: 13, hh: 6.5, maxH: 34 }
const isoCols = s.grid
  ? Array.from({ length: s.grid.n * s.grid.n }, (_, idx) => {
      const i = idx % s.grid!.n
      const j = Math.floor(idx / s.grid!.n)
      const bx = 100 + (i - j) * ISO.hw
      const by = 46 + (i + j) * ISO.hh + (5 - s.grid!.n) * ISO.hh
      const h = s.grid!.heights[idx]! * ISO.maxH
      return { i, j, bx, by, h, depth: i + j }
    }).sort((a, b) => a.depth - b.depth)
  : []
function isoTop(c: { bx: number; by: number; h: number }): string {
  const y = c.by - c.h
  return `${c.bx},${y - ISO.hh} ${c.bx + ISO.hw},${y} ${c.bx},${y + ISO.hh} ${c.bx - ISO.hw},${y}`
}
function isoRight(c: { bx: number; by: number; h: number }): string {
  return `${c.bx},${c.by + ISO.hh} ${c.bx + ISO.hw},${c.by} ${c.bx + ISO.hw},${c.by - c.h} ${c.bx},${c.by + ISO.hh - c.h}`
}
function isoLeft(c: { bx: number; by: number; h: number }): string {
  return `${c.bx},${c.by + ISO.hh} ${c.bx - ISO.hw},${c.by} ${c.bx - ISO.hw},${c.by - c.h} ${c.bx},${c.by + ISO.hh - c.h}`
}

// globe stations: fixed latitudes, longitudes spread deterministically enough
// for decoration (the scene's own randomness already varied everything else)
const GLOBE = { cx: 100, cy: 60, r: 40 }
const globeLats = [-0.55, -0.2, 0.25, 0.55]
const globeStations = globeLats.map((lat, k) => ({
  x: GLOBE.cx + GLOBE.r * 0.72 * Math.cos(lat * Math.PI) * (k % 2 ? -0.65 : 0.8),
  y: GLOBE.cy + GLOBE.r * lat
}))
</script>

<template>
  <div
    ref="root"
    class="ambient-scene pointer-events-none absolute inset-0 overflow-hidden"
    :class="{ 'ambient-scene--paused': !animating }"
    :style="{ '--sa': s.colorA, '--sb': s.colorB, '--dur': `${s.dur}s` }"
    aria-hidden="true"
  >
    <!-- ── 3D cube: CSS transforms, not SVG paths ─────────────────────────── -->
    <div v-if="s.kind === 'cube'" class="scene-cube-stage">
      <div class="scene-cube">
        <div v-for="face in ['front', 'back', 'right', 'left', 'top', 'bottom']" :key="face" class="scene-cube__face" :class="`scene-cube__face--${face}`">
          <span v-for="b in 4" :key="b" class="scene-cube__bar" :style="{ '--i': b, height: `${18 + ((b * 37) % 42)}%` }" />
        </div>
      </div>
    </div>

    <svg v-else class="ambient-scene__svg" :viewBox="`0 0 ${W} ${H}`" preserveAspectRatio="xMidYMid meet" fill="none" focusable="false">
      <!-- candlesticks -->
      <g v-if="s.kind === 'candles' && s.candles">
        <g v-for="(c, i) in s.candles" :key="i" class="sc-rise" :style="{ '--i': i }">
          <line :x1="candleX(i)" :x2="candleX(i)" :y1="yAt(c.high)" :y2="yAt(c.low)" class="sc-ink" :stroke="c.up ? 'var(--sa)' : 'var(--sb)'" stroke-width="1.2" />
          <rect
            :x="candleX(i) - candleW / 2"
            :y="yAt(Math.max(c.open, c.close))"
            :width="candleW"
            :height="Math.max(1.5, Math.abs(yAt(c.open) - yAt(c.close)))"
            rx="1"
            :fill="c.up ? 'var(--sa)' : 'var(--sb)'"
            opacity="0.85"
          />
        </g>
      </g>

      <!-- multi-line -->
      <g v-else-if="s.kind === 'lines' && s.series">
        <polyline
          v-for="(series, i) in s.series"
          :key="i"
          class="sc-draw"
          :style="{ '--i': i * 4 }"
          :points="polyPoints(series)"
          :stroke="i === 0 ? 'var(--sa)' : 'var(--sb)'"
          :stroke-width="i === 0 ? 2 : 1.4"
          :opacity="1 - i * 0.3"
          stroke-linecap="round"
          stroke-linejoin="round"
          pathLength="1"
        />
        <circle v-if="lastPoint" class="sc-pulse" :cx="lastPoint.x" :cy="lastPoint.y" r="2.6" fill="var(--sa)" />
      </g>

      <!-- bar chart -->
      <g v-else-if="s.kind === 'bars' && s.bars">
        <rect
          v-for="(v, i) in s.bars"
          :key="i"
          class="sc-grow sc-sway"
          :style="{ '--i': i }"
          :x="xAt(i, s.bars.length) - Math.min(9, (plotW / s.bars.length) * 0.32)"
          :y="yAt(v)"
          :width="Math.min(18, (plotW / s.bars.length) * 0.64)"
          :height="v * plotH"
          rx="2"
          :fill="i % 2 ? 'var(--sb)' : 'var(--sa)'"
          opacity="0.8"
        />
      </g>

      <!-- donut -->
      <g v-else-if="s.kind === 'donut' && s.segments" class="sc-slow-spin" style="transform-origin: 100px 60px">
        <circle
          v-for="(seg, i) in donutSegs"
          :key="i"
          class="sc-fade"
          :style="{ '--i': i * 3 }"
          cx="100"
          cy="60"
          :r="DONUT_R"
          :stroke="i % 2 ? 'var(--sb)' : 'var(--sa)'"
          stroke-width="13"
          :stroke-dasharray="`${Math.max(0, seg.len - 3)} ${DONUT_C - seg.len + 3}`"
          :stroke-dashoffset="-seg.start"
          :opacity="0.85 - i * 0.12"
          transform="rotate(-90 100 60)"
        />
      </g>

      <!-- radar -->
      <g v-else-if="s.kind === 'radar' && s.values">
        <polygon v-for="ring in [0.33, 0.66, 1]" :key="ring" :points="radarRing(s.values.length, ring)" class="sc-web" />
        <line v-for="(_, k) in s.values" :key="`ax${k}`" x1="100" y1="60" :x2="radarPoint(k, s.values.length, 1).split(',')[0]" :y2="radarPoint(k, s.values.length, 1).split(',')[1]" class="sc-web" />
        <polygon :points="radarShape" class="sc-radar-shape" fill="var(--sa)" stroke="var(--sa)" stroke-width="1.5" />
        <line class="sc-beam" x1="100" y1="60" x2="100" :y2="60 - RADAR_R" stroke="var(--sb)" stroke-width="1.2" stroke-linecap="round" />
      </g>

      <!-- heatmap -->
      <g v-else-if="s.kind === 'heatmap' && s.heat">
        <rect
          v-for="(v, i) in s.heat.cells"
          :key="i"
          class="sc-twinkle"
          :style="{ '--i': i % 9, '--base': v * 0.9 }"
          :x="PX + (i % s.heat.cols) * heatCell.w + 1"
          :y="PY + Math.floor(i / s.heat.cols) * heatCell.h + 1"
          :width="heatCell.w - 2"
          :height="heatCell.h - 2"
          rx="1.5"
          :fill="v > 0.55 ? 'var(--sa)' : 'var(--sb)'"
        />
      </g>

      <!-- scatter -->
      <g v-else-if="s.kind === 'scatter' && s.points">
        <circle
          v-for="(p, i) in s.points"
          :key="i"
          class="sc-fade sc-drift"
          :style="{ '--i': i % 8, '--dx': `${((i * 7) % 11) - 5}px`, '--dy': `${((i * 5) % 9) - 4}px` }"
          :cx="PX + p.x * plotW"
          :cy="PY + p.y * plotH"
          :r="p.r"
          :fill="i % 3 ? 'var(--sa)' : 'var(--sb)'"
          opacity="0.75"
        />
      </g>

      <!-- order-book depth -->
      <g v-else-if="s.kind === 'depth' && s.depth">
        <path :d="depthPath(s.depth.bids, -1)" fill="var(--sa)" opacity="0.3" class="sc-breathe" style="--i: 0" />
        <path :d="depthPath(s.depth.bids, -1)" stroke="var(--sa)" stroke-width="1.5" class="sc-breathe" style="--i: 0" />
        <path :d="depthPath(s.depth.asks, 1)" fill="var(--sb)" opacity="0.3" class="sc-breathe" style="--i: 2" />
        <path :d="depthPath(s.depth.asks, 1)" stroke="var(--sb)" stroke-width="1.5" class="sc-breathe" style="--i: 2" />
        <line x1="100" :y1="PY" x2="100" :y2="H - PY" class="sc-mid" />
      </g>

      <!-- gauge -->
      <g v-else-if="s.kind === 'gauge'">
        <path :d="gaugeTrack" class="sc-web" stroke-width="6" stroke-linecap="round" />
        <path :d="gaugeTrack" stroke="var(--sa)" stroke-width="6" stroke-linecap="round" pathLength="1" class="sc-gauge-arc" :style="{ '--val': s.value }" />
        <line v-for="deg in gaugeTicks" :key="deg" :x1="gaugePoint(deg, GAUGE.r + 5).split(' ')[0]" :y1="gaugePoint(deg, GAUGE.r + 5).split(' ')[1]" :x2="gaugePoint(deg, GAUGE.r + 9).split(' ')[0]" :y2="gaugePoint(deg, GAUGE.r + 9).split(' ')[1]" class="sc-web" />
        <g class="sc-needle" :style="{ '--sweep': `${gaugeSweepDeg}deg` }">
          <line :x1="GAUGE.cx" :y1="GAUGE.cy" :x2="gaugePoint(210, GAUGE.r - 9).split(' ')[0]" :y2="gaugePoint(210, GAUGE.r - 9).split(' ')[1]" stroke="var(--sb)" stroke-width="2" stroke-linecap="round" />
        </g>
        <circle :cx="GAUGE.cx" :cy="GAUGE.cy" r="3.4" fill="var(--sb)" />
      </g>

      <!-- isometric 3D bars -->
      <g v-else-if="s.kind === 'bars3d'">
        <g v-for="(c, i) in isoCols" :key="i" class="sc-grow" :style="{ '--i': c.depth * 2 }">
          <polygon :points="isoLeft(c)" fill="var(--sa)" opacity="0.35" />
          <polygon :points="isoRight(c)" fill="var(--sa)" opacity="0.55" />
          <polygon :points="isoTop(c)" fill="var(--sb)" opacity="0.9" />
        </g>
      </g>

      <!-- wireframe globe -->
      <g v-else-if="s.kind === 'globe'">
        <circle :cx="GLOBE.cx" :cy="GLOBE.cy" :r="GLOBE.r" stroke="var(--sa)" stroke-width="1.5" opacity="0.8" />
        <ellipse v-for="lat in globeLats" :key="lat" :cx="GLOBE.cx" :cy="GLOBE.cy + GLOBE.r * lat" :rx="Math.sqrt(1 - lat * lat) * GLOBE.r" :ry="Math.sqrt(1 - lat * lat) * GLOBE.r * 0.22" class="sc-web" />
        <ellipse class="sc-meridian" :cx="GLOBE.cx" :cy="GLOBE.cy" :rx="GLOBE.r" :ry="GLOBE.r" stroke="var(--sa)" stroke-width="1" style="transform-origin: 100px 60px" />
        <circle v-for="(st, i) in globeStations" :key="`st${i}`" class="sc-twinkle" :style="{ '--i': i * 2, '--base': 0.9 }" :cx="st.x" :cy="st.y" r="1.8" fill="var(--sb)" />
        <g class="sc-orbit" style="transform-origin: 100px 60px">
          <ellipse :cx="GLOBE.cx" :cy="GLOBE.cy" :rx="GLOBE.r + 11" :ry="(GLOBE.r + 11) * 0.34" class="sc-web" stroke-dasharray="3 4" />
          <circle :cx="GLOBE.cx + GLOBE.r + 11" :cy="GLOBE.cy" r="2.2" fill="var(--sb)" />
        </g>
      </g>

      <!-- layered ribbon (pseudo-3D surface) -->
      <g v-else-if="s.kind === 'ribbon' && s.layers" class="sc-ribbon-tilt" style="transform-origin: 100px 60px">
        <g v-for="(layer, i) in s.layers" :key="i" class="sc-float" :style="{ '--i': i * 3, transform: `translateY(${-i * 9}px)` }">
          <path :d="areaPath(layer)" :fill="i % 2 ? 'var(--sb)' : 'var(--sa)'" :opacity="0.16 + i * 0.07" />
          <polyline :points="polyPoints(layer)" :stroke="i % 2 ? 'var(--sb)' : 'var(--sa)'" stroke-width="1.4" :opacity="0.5 + i * 0.12" stroke-linejoin="round" class="sc-draw" :style="{ '--i': i * 4 }" pathLength="1" />
        </g>
      </g>
    </svg>
  </div>
</template>

<style scoped>
.ambient-scene {
  opacity: 0.5;
}
/* Out of view or in a background tab: stop paying for frames nobody sees. Paused
   rather than removed, so coming back resumes the cycle instead of restarting it. */
.ambient-scene--paused,
.ambient-scene--paused :deep(*) {
  animation-play-state: paused !important;
}
.ambient-scene__svg {
  width: 100%;
  height: 100%;
}

/* ── shared inks ──────────────────────────────────────────────────────────── */
.sc-web {
  fill: none;
  stroke: color-mix(in oklch, var(--ui-text-dimmed) 55%, transparent);
  stroke-width: 1;
}
.sc-mid {
  stroke: color-mix(in oklch, var(--ui-text-dimmed) 70%, transparent);
  stroke-dasharray: 2 3;
  animation: sc-mid-pulse calc(var(--dur) / 2) ease-in-out infinite;
}
.sc-ink {
  stroke-linecap: round;
}

/* ── shared moves (staggered by --i) ──────────────────────────────────────── */
.sc-rise {
  transform-box: fill-box;
  transform-origin: bottom;
  animation: sc-rise 0.6s cubic-bezier(0.22, 1, 0.36, 1) calc(var(--i, 0) * 70ms) both;
}
.sc-grow {
  transform-box: fill-box;
  transform-origin: bottom;
  animation: sc-rise 0.7s cubic-bezier(0.22, 1, 0.36, 1) calc(var(--i, 0) * 80ms) both;
}
.sc-sway {
  animation:
    sc-rise 0.7s cubic-bezier(0.22, 1, 0.36, 1) calc(var(--i, 0) * 80ms) both,
    sc-sway var(--dur) ease-in-out calc(0.7s + var(--i, 0) * 0.35s) infinite;
}
.sc-fade {
  animation: sc-fade 0.6s ease calc(var(--i, 0) * 60ms) both;
}
.sc-draw {
  stroke-dasharray: 1;
  stroke-dashoffset: 1;
  animation: sc-draw 1.4s cubic-bezier(0.4, 0, 0.2, 1) calc(var(--i, 0) * 120ms) forwards;
}
.sc-pulse {
  animation: sc-pulse calc(var(--dur) / 4) ease-out 1.4s infinite;
}
.sc-twinkle {
  opacity: var(--base, 0.8);
  animation: sc-twinkle var(--dur) ease-in-out calc(var(--i, 0) * 0.3s) infinite;
}
.sc-drift {
  animation:
    sc-fade 0.6s ease calc(var(--i, 0) * 60ms) both,
    sc-drift var(--dur) ease-in-out calc(var(--i, 0) * 0.4s) infinite;
}
.sc-breathe {
  transform-box: fill-box;
  transform-origin: bottom;
  animation: sc-breathe var(--dur) ease-in-out calc(var(--i, 0) * 0.6s) infinite;
}
.sc-float {
  animation: sc-float var(--dur) ease-in-out calc(var(--i, 0) * 0.5s) infinite;
}
.sc-slow-spin {
  animation: sc-spin calc(var(--dur) * 4) linear infinite;
}
.sc-radar-shape {
  fill-opacity: 0.22;
  transform-origin: 100px 60px;
  animation: sc-radar var(--dur) ease-in-out infinite;
}
.sc-beam {
  transform-origin: 100px 60px;
  animation: sc-spin calc(var(--dur) / 2) linear infinite;
}
.sc-meridian {
  animation: sc-meridian calc(var(--dur) / 1.5) ease-in-out infinite;
}
.sc-orbit {
  animation: sc-spin calc(var(--dur) * 1.5) linear infinite;
}
.sc-gauge-arc {
  stroke-dasharray: var(--val, 0.5) 1;
  stroke-dashoffset: 0;
  animation: sc-gauge 1.6s cubic-bezier(0.22, 1, 0.36, 1) both;
}
.sc-needle {
  transform-origin: 100px 78px;
  rotate: var(--sweep, 120deg);
  animation: sc-needle 1.6s cubic-bezier(0.22, 1, 0.36, 1) both, sc-wobble var(--dur) ease-in-out 1.6s infinite;
}
.sc-ribbon-tilt {
  transform: scale(1, 0.82) skewX(-6deg);
}

@keyframes sc-rise {
  from { transform: scaleY(0); opacity: 0; }
  to { transform: scaleY(1); opacity: 1; }
}
@keyframes sc-sway {
  0%, 100% { transform: scaleY(1); }
  50% { transform: scaleY(0.93); }
}
@keyframes sc-fade {
  from { opacity: 0; }
}
@keyframes sc-draw {
  to { stroke-dashoffset: 0; }
}
@keyframes sc-pulse {
  0% { opacity: 1; r: 2.6px; }
  70%, 100% { opacity: 0; r: 7px; }
}
@keyframes sc-twinkle {
  0%, 100% { opacity: var(--base, 0.8); }
  50% { opacity: calc(var(--base, 0.8) * 0.35); }
}
@keyframes sc-drift {
  0%, 100% { translate: 0 0; }
  50% { translate: var(--dx, 4px) var(--dy, -3px); }
}
@keyframes sc-breathe {
  0%, 100% { transform: scaleY(1); }
  50% { transform: scaleY(0.94); }
}
@keyframes sc-float {
  0%, 100% { translate: 0 0; }
  50% { translate: 0 -4px; }
}
@keyframes sc-spin {
  to { transform: rotate(360deg); }
}
@keyframes sc-radar {
  0%, 100% { transform: scale(1); fill-opacity: 0.22; }
  50% { transform: scale(1.05); fill-opacity: 0.3; }
}
@keyframes sc-meridian {
  0%, 100% { transform: scaleX(1); }
  50% { transform: scaleX(0.12); }
}
@keyframes sc-gauge {
  from { stroke-dasharray: 0 1; }
}
@keyframes sc-needle {
  from { rotate: 0deg; }
}
@keyframes sc-wobble {
  0%, 100% { transform: rotate(0deg); }
  50% { transform: rotate(-3.5deg); }
}
@keyframes sc-mid-pulse {
  0%, 100% { opacity: 0.9; }
  50% { opacity: 0.35; }
}

/* ── the CSS-3D cube ──────────────────────────────────────────────────────── */
.scene-cube-stage {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  perspective: 480px;
}
.scene-cube {
  --edge: 74px;
  position: relative;
  width: var(--edge);
  height: var(--edge);
  transform-style: preserve-3d;
  animation: scene-cube-spin calc(var(--dur) * 2.2) linear infinite;
}
.scene-cube__face {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: flex-end;
  justify-content: space-evenly;
  gap: 6%;
  padding: 12% 10%;
  border: 1.5px solid color-mix(in srgb, var(--sa) 80%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--sa) 7%, transparent);
  box-shadow: 0 0 18px -6px color-mix(in srgb, var(--sa) 60%, transparent) inset;
}
.scene-cube__face--front { transform: translateZ(calc(var(--edge) / 2)); }
.scene-cube__face--back { transform: rotateY(180deg) translateZ(calc(var(--edge) / 2)); }
.scene-cube__face--right { transform: rotateY(90deg) translateZ(calc(var(--edge) / 2)); }
.scene-cube__face--left { transform: rotateY(-90deg) translateZ(calc(var(--edge) / 2)); }
.scene-cube__face--top { transform: rotateX(90deg) translateZ(calc(var(--edge) / 2)); }
.scene-cube__face--bottom { transform: rotateX(-90deg) translateZ(calc(var(--edge) / 2)); }
.scene-cube__bar {
  width: 14%;
  border-radius: 2px;
  background: color-mix(in srgb, var(--sb) 85%, transparent);
  animation: sc-cube-bar calc(var(--dur) / 2) ease-in-out calc(var(--i, 0) * 0.3s) infinite;
}
@keyframes scene-cube-spin {
  from { transform: rotateX(-18deg) rotateY(0deg); }
  to { transform: rotateX(-18deg) rotateY(360deg); }
}
@keyframes sc-cube-bar {
  0%, 100% { transform: scaleY(1); }
  50% { transform: scaleY(0.55); }
}

@media (prefers-reduced-motion: reduce) {
  .ambient-scene *,
  .scene-cube,
  .scene-cube__bar {
    animation: none !important;
  }
  .sc-draw {
    stroke-dashoffset: 0;
  }
  .sc-rise,
  .sc-grow,
  .sc-sway,
  .sc-fade,
  .sc-drift {
    opacity: 1;
    transform: none;
  }
}
</style>
