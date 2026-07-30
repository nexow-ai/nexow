<script setup lang="ts">
// Decorative celebration SVG for badge unlocks / detail hero. Motifs and motion
// differ by tier (bronze/silver/gold) and prestige (rare/legend); rings + sparks
// animate unless the user prefers reduced motion.
const props = withDefaults(defineProps<{
  variant?: 'locked' | 'bronze' | 'silver' | 'gold' | 'rare' | 'legend'
  celebrating?: boolean
}>(), {
  variant: 'gold',
  celebrating: true
})

const PALETTE: Record<NonNullable<typeof props.variant>, { a: string, b: string, c: string }> = {
  locked: { a: '#8b93a0', b: '#5c6573', c: '#c5cad3' },
  bronze: { a: '#cd9a67', b: '#8c5a2b', c: '#f0d2a8' },
  silver: { a: '#d9dee6', b: '#8e99a8', c: '#f4f6f8' },
  gold: { a: '#f2ca55', b: '#c98f1b', c: '#ffe9a8' },
  rare: { a: '#6eb6f5', b: '#2f6fd6', c: '#cfe8ff' },
  legend: { a: '#c6a6f5', b: '#7c4dd8', c: '#efe4ff' }
}

const colors = computed(() => PALETTE[props.variant])
const motif = computed(() => props.variant)

/** Outer spark positions — denser for prestige, warmer spread for metal tiers. */
const sparks = computed(() => {
  if (motif.value === 'legend') {
    return [
      { x: 50, y: 4, delay: '0s', r: 1.8 },
      { x: 78, y: 14, delay: '0.1s', r: 1.4 },
      { x: 94, y: 38, delay: '0.2s', r: 1.6 },
      { x: 90, y: 68, delay: '0.08s', r: 1.3 },
      { x: 70, y: 92, delay: '0.28s', r: 1.7 },
      { x: 30, y: 92, delay: '0.16s', r: 1.5 },
      { x: 10, y: 68, delay: '0.32s', r: 1.4 },
      { x: 6, y: 38, delay: '0.22s', r: 1.6 },
      { x: 22, y: 14, delay: '0.12s', r: 1.3 },
      { x: 50, y: 96, delay: '0.05s', r: 1.2 }
    ]
  }
  if (motif.value === 'rare') {
    return [
      { x: 50, y: 6, delay: '0s', r: 1.5 },
      { x: 86, y: 26, delay: '0.15s', r: 1.3 },
      { x: 90, y: 60, delay: '0.3s', r: 1.4 },
      { x: 68, y: 90, delay: '0.1s', r: 1.2 },
      { x: 32, y: 90, delay: '0.25s', r: 1.3 },
      { x: 10, y: 60, delay: '0.35s', r: 1.4 },
      { x: 14, y: 26, delay: '0.18s', r: 1.2 },
      { x: 50, y: 50, delay: '0.4s', r: 0.9 }
    ]
  }
  return [
    { x: 50, y: 8, delay: '0s', r: 1.6 },
    { x: 88, y: 28, delay: '0.12s', r: 1.5 },
    { x: 92, y: 62, delay: '0.24s', r: 1.4 },
    { x: 70, y: 90, delay: '0.08s', r: 1.5 },
    { x: 30, y: 90, delay: '0.2s', r: 1.4 },
    { x: 8, y: 62, delay: '0.32s', r: 1.5 },
    { x: 12, y: 28, delay: '0.16s', r: 1.3 },
    { x: 50, y: 94, delay: '0.28s', r: 1.2 }
  ]
})

/** Gold / legend radial star points (polar → cartesian around center). */
function starPoints(count: number, inner: number, outer: number): string {
  const cx = 50
  const cy = 50
  const pts: string[] = []
  for (let i = 0; i < count * 2; i++) {
    const r = i % 2 === 0 ? outer : inner
    const a = (Math.PI / count) * i - Math.PI / 2
    pts.push(`${(cx + Math.cos(a) * r).toFixed(2)},${(cy + Math.sin(a) * r).toFixed(2)}`)
  }
  return pts.join(' ')
}

const goldStar = starPoints(8, 18, 34)
const legendStar = starPoints(12, 16, 38)
</script>

<template>
  <svg
    class="burst"
    :class="[`burst--${motif}`, { 'burst--live': celebrating }]"
    viewBox="0 0 100 100"
    aria-hidden="true"
  >
    <defs>
      <radialGradient :id="`burst-glow-${variant}`" cx="50%" cy="50%" r="50%">
        <stop offset="0%" :stop-color="colors.c" stop-opacity="0.55" />
        <stop offset="55%" :stop-color="colors.a" stop-opacity="0.18" />
        <stop offset="100%" :stop-color="colors.b" stop-opacity="0" />
      </radialGradient>
      <linearGradient :id="`burst-ring-${variant}`" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" :stop-color="colors.c" />
        <stop offset="50%" :stop-color="colors.a" />
        <stop offset="100%" :stop-color="colors.b" />
      </linearGradient>
    </defs>

    <circle class="burst-glow" cx="50" cy="50" r="46" :fill="`url(#burst-glow-${variant})`" />

    <!-- Bronze: ember arcs + warm ember cores -->
    <g v-if="motif === 'bronze'" class="motif motif-bronze" fill="none" :stroke="`url(#burst-ring-${variant})`">
      <path class="ember-arc" d="M22 58 C 30 28, 70 22, 80 48" stroke-width="1.6" stroke-linecap="round" opacity="0.75" />
      <path class="ember-arc ember-arc-b" d="M18 64 C 34 88, 72 86, 84 56" stroke-width="1.1" stroke-linecap="round" opacity="0.4" />
      <g class="embers" :fill="colors.c">
        <circle class="ember" cx="34" cy="36" r="1.8" />
        <circle class="ember ember-b" cx="58" cy="30" r="1.3" />
        <circle class="ember ember-c" cx="72" cy="44" r="1.5" />
      </g>
    </g>

    <!-- Silver: cool gleam rays + mirror shards -->
    <g v-else-if="motif === 'silver'" class="motif motif-silver">
      <g class="gleam-rays" fill="none" :stroke="colors.c" stroke-width="0.9" stroke-linecap="round" opacity="0.55">
        <line x1="50" y1="12" x2="50" y2="22" />
        <line x1="78" y1="22" x2="72" y2="30" />
        <line x1="88" y1="50" x2="78" y2="50" />
        <line x1="78" y1="78" x2="72" y2="70" />
        <line x1="50" y1="88" x2="50" y2="78" />
        <line x1="22" y1="78" x2="28" y2="70" />
        <line x1="12" y1="50" x2="22" y2="50" />
        <line x1="22" y1="22" x2="28" y2="30" />
      </g>
      <g class="shards" :fill="colors.a" opacity="0.35">
        <polygon points="50,24 56,38 44,38" />
        <polygon class="shard-b" points="68,50 54,56 54,44" />
        <polygon class="shard-c" points="50,76 44,62 56,62" />
      </g>
    </g>

    <!-- Gold: radiant star burst -->
    <g v-else-if="motif === 'gold'" class="motif motif-gold">
      <polygon
        class="gold-star"
        :points="goldStar"
        fill="none"
        :stroke="`url(#burst-ring-${variant})`"
        stroke-width="1.1"
        opacity="0.7"
      />
      <g class="gold-rays" fill="none" :stroke="colors.c" stroke-width="1.2" stroke-linecap="round" opacity="0.65">
        <line x1="50" y1="6" x2="50" y2="16" />
        <line x1="84" y1="18" x2="76" y2="26" />
        <line x1="94" y1="50" x2="84" y2="50" />
        <line x1="84" y1="82" x2="76" y2="74" />
        <line x1="50" y1="94" x2="50" y2="84" />
        <line x1="16" y1="82" x2="24" y2="74" />
        <line x1="6" y1="50" x2="16" y2="50" />
        <line x1="16" y1="18" x2="24" y2="26" />
      </g>
    </g>

    <!-- Rare: dashed orbital rings + constellation -->
    <g v-else-if="motif === 'rare'" class="motif motif-rare" fill="none" :stroke="`url(#burst-ring-${variant})`">
      <circle class="orbit-a" cx="50" cy="50" r="28" stroke-width="1.2" stroke-dasharray="3 5" opacity="0.7" />
      <circle class="orbit-b" cx="50" cy="50" r="36" stroke-width="0.9" stroke-dasharray="2 7" opacity="0.4" />
      <g class="constellation" :fill="colors.c">
        <circle class="star-dot" cx="50" cy="22" r="1.4" />
        <circle class="star-dot" cx="72" cy="34" r="1.1" style="--spark-delay: 0.15s" />
        <circle class="star-dot" cx="76" cy="58" r="1.3" style="--spark-delay: 0.3s" />
        <circle class="star-dot" cx="58" cy="76" r="1.0" style="--spark-delay: 0.1s" />
        <circle class="star-dot" cx="34" cy="72" r="1.2" style="--spark-delay: 0.25s" />
        <circle class="star-dot" cx="24" cy="48" r="1.1" style="--spark-delay: 0.35s" />
      </g>
      <path
        class="constellation-line"
        d="M50 22 L72 34 L76 58 L58 76 L34 72 L24 48 Z"
        stroke-width="0.6"
        opacity="0.35"
        :stroke="colors.a"
      />
    </g>

    <!-- Legend: multi-point crown flare + aurora ribbon -->
    <g v-else-if="motif === 'legend'" class="motif motif-legend">
      <polygon
        class="legend-star"
        :points="legendStar"
        fill="none"
        :stroke="`url(#burst-ring-${variant})`"
        stroke-width="1.15"
        opacity="0.75"
      />
      <path
        class="aurora"
        d="M16 48 C 28 30, 42 66, 50 40 C 58 18, 72 62, 84 44"
        fill="none"
        :stroke="colors.c"
        stroke-width="1.4"
        stroke-linecap="round"
        stroke-dasharray="6 4"
        opacity="0.55"
      />
      <g class="crown-tips" :fill="colors.a" opacity="0.55">
        <polygon points="50,10 53,18 47,18" />
        <polygon points="68,16 70,24 64,22" />
        <polygon points="32,16 36,22 30,24" />
      </g>
    </g>

    <!-- Locked / shared soft orbital arcs -->
    <g v-else class="burst-orbit" fill="none" :stroke="`url(#burst-ring-${variant})`" stroke-width="1.2" stroke-linecap="round">
      <path d="M18 42 C 28 18, 72 18, 82 42" opacity="0.7" />
      <path d="M16 58 C 30 86, 70 86, 84 58" opacity="0.45" />
    </g>

    <!-- Shared expanding hex rings (quieter on locked) -->
    <g class="burst-rings" fill="none" :stroke="`url(#burst-ring-${variant})`" stroke-linejoin="round">
      <polygon class="ring ring-a" points="50,16 78,32 78,68 50,84 22,68 22,32" stroke-width="1.4" opacity="0.85" />
      <polygon class="ring ring-b" points="50,10 84,28 84,72 50,90 16,72 16,28" stroke-width="1" opacity="0.45" />
      <polygon
        v-if="motif !== 'locked'"
        class="ring ring-c"
        points="50,4 90,24 90,76 50,96 10,76 10,24"
        stroke-width="0.7"
        opacity="0.25"
      />
    </g>

    <!-- Radiating sparks -->
    <g v-if="celebrating && motif !== 'locked'" class="burst-sparks">
      <circle
        v-for="(spark, i) in sparks"
        :key="i"
        class="spark"
        :cx="spark.x"
        :cy="spark.y"
        :r="spark.r"
        :fill="colors.c"
        :style="{ '--spark-delay': spark.delay }"
      />
    </g>

    <!-- Inner diamond / core pulse — sharper for prestige -->
    <polygon
      class="burst-core"
      :points="motif === 'legend' ? '50,30 66,50 50,70 34,50' : '50,34 62,50 50,66 38,50'"
      :fill="colors.a"
      opacity="0.35"
    />
  </svg>
</template>

<style scoped>
.burst {
  width: 100%;
  height: 100%;
  overflow: visible;
}

.burst-glow {
  transform-origin: 50% 50%;
}

.burst--live .burst-glow {
  animation: burst-breathe 2.4s ease-in-out infinite;
}

.burst--live .burst-orbit {
  transform-origin: 50% 50%;
  animation: burst-spin 10s linear infinite;
}

.burst--live .ring-a {
  transform-origin: 50% 50%;
  animation: burst-pulse 2.2s ease-out infinite;
}

.burst--live .ring-b {
  transform-origin: 50% 50%;
  animation: burst-pulse 2.2s ease-out 0.25s infinite;
}

.burst--live .ring-c {
  transform-origin: 50% 50%;
  animation: burst-pulse 2.2s ease-out 0.5s infinite;
}

.burst--live .burst-core {
  transform-origin: 50% 50%;
  animation: burst-core 1.8s ease-in-out infinite;
}

/* Bronze — slow ember rise */
.burst--live.burst--bronze .ember-arc {
  transform-origin: 50% 50%;
  animation: ember-sway 3.6s ease-in-out infinite;
}

.burst--live.burst--bronze .ember-arc-b {
  animation: ember-sway 4.2s ease-in-out 0.4s infinite reverse;
}

.burst--live.burst--bronze .ember {
  animation: ember-float 2.4s ease-in-out infinite;
}

.burst--live.burst--bronze .ember-b {
  animation-delay: 0.35s;
}

.burst--live.burst--bronze .ember-c {
  animation-delay: 0.7s;
}

.burst--live.burst--bronze .burst-glow {
  animation-duration: 3.2s;
}

/* Silver — cool gleam rotate + shard shimmer */
.burst--live.burst--silver .gleam-rays {
  transform-origin: 50% 50%;
  animation: burst-spin 14s linear infinite;
}

.burst--live.burst--silver .shards {
  transform-origin: 50% 50%;
  animation: shard-shimmer 2.8s ease-in-out infinite;
}

.burst--live.burst--silver .shard-b {
  animation: shard-shimmer 2.8s ease-in-out 0.4s infinite;
}

.burst--live.burst--silver .shard-c {
  animation: shard-shimmer 2.8s ease-in-out 0.8s infinite;
}

/* Gold — star spin + ray pulse */
.burst--live.burst--gold .gold-star {
  transform-origin: 50% 50%;
  animation: burst-spin 18s linear infinite;
}

.burst--live.burst--gold .gold-rays {
  transform-origin: 50% 50%;
  animation: ray-pulse 2s ease-in-out infinite;
}

.burst--live.burst--gold .burst-core {
  animation: burst-core 1.4s ease-in-out infinite;
}

/* Rare — counter-rotating orbits + twinkling constellation */
.burst--live.burst--rare .orbit-a {
  transform-origin: 50% 50%;
  animation: burst-spin 12s linear infinite;
}

.burst--live.burst--rare .orbit-b {
  transform-origin: 50% 50%;
  animation: burst-spin 18s linear infinite reverse;
}

.burst--live.burst--rare .star-dot {
  animation: star-twinkle 1.8s ease-in-out infinite;
  animation-delay: var(--spark-delay, 0s);
}

.burst--live.burst--rare .constellation-line {
  animation: line-fade 3s ease-in-out infinite;
}

/* Legend — dramatic flare + aurora wave */
.burst--live.burst--legend .legend-star {
  transform-origin: 50% 50%;
  animation: legend-flare 10s linear infinite;
}

.burst--live.burst--legend .aurora {
  animation: aurora-wave 3.2s ease-in-out infinite;
}

.burst--live.burst--legend .crown-tips {
  transform-origin: 50% 18%;
  animation: crown-bob 2.2s ease-in-out infinite;
}

.burst--live.burst--legend .burst-glow {
  animation: burst-breathe 1.8s ease-in-out infinite;
}

.burst--live.burst--legend .burst-core {
  animation: burst-core 1.2s ease-in-out infinite;
}

.spark {
  transform-origin: 50px 50px;
  animation: burst-spark 1.6s ease-out infinite;
  animation-delay: var(--spark-delay, 0s);
}

.burst--legend .spark {
  animation-duration: 1.25s;
}

@keyframes burst-breathe {
  0%, 100% { opacity: 0.75; transform: scale(0.96); }
  50% { opacity: 1; transform: scale(1.04); }
}

@keyframes burst-spin {
  to { transform: rotate(360deg); }
}

@keyframes burst-pulse {
  0% { opacity: 0.9; transform: scale(0.72); }
  70% { opacity: 0.15; transform: scale(1.08); }
  100% { opacity: 0; transform: scale(1.16); }
}

@keyframes burst-core {
  0%, 100% { opacity: 0.28; transform: scale(0.92) rotate(0deg); }
  50% { opacity: 0.5; transform: scale(1.08) rotate(8deg); }
}

@keyframes burst-spark {
  0% { opacity: 0; transform: scale(0.4); }
  25% { opacity: 1; }
  100% { opacity: 0; transform: scale(1.4) translateY(-2px); }
}

@keyframes ember-sway {
  0%, 100% { opacity: 0.55; transform: rotate(-4deg); }
  50% { opacity: 0.9; transform: rotate(4deg); }
}

@keyframes ember-float {
  0%, 100% { opacity: 0.35; transform: translateY(0) scale(0.85); }
  50% { opacity: 1; transform: translateY(-4px) scale(1.15); }
}

@keyframes shard-shimmer {
  0%, 100% { opacity: 0.25; }
  50% { opacity: 0.55; }
}

@keyframes ray-pulse {
  0%, 100% { opacity: 0.4; transform: scale(0.96); }
  50% { opacity: 0.85; transform: scale(1.04); }
}

@keyframes star-twinkle {
  0%, 100% { opacity: 0.25; transform: scale(0.7); }
  40% { opacity: 1; transform: scale(1.25); }
}

@keyframes line-fade {
  0%, 100% { opacity: 0.2; }
  50% { opacity: 0.5; }
}

@keyframes legend-flare {
  to { transform: rotate(360deg); }
}

@keyframes aurora-wave {
  0%, 100% { opacity: 0.35; stroke-dashoffset: 0; }
  50% { opacity: 0.75; stroke-dashoffset: 8; }
}

@keyframes crown-bob {
  0%, 100% { transform: translateY(0); opacity: 0.45; }
  50% { transform: translateY(-2px); opacity: 0.8; }
}

@media (prefers-reduced-motion: reduce) {
  .burst--live .burst-glow,
  .burst--live .burst-orbit,
  .burst--live .ring-a,
  .burst--live .ring-b,
  .burst--live .ring-c,
  .burst--live .burst-core,
  .burst--live.burst--bronze .ember-arc,
  .burst--live.burst--bronze .ember-arc-b,
  .burst--live.burst--bronze .ember,
  .burst--live.burst--silver .gleam-rays,
  .burst--live.burst--silver .shards,
  .burst--live.burst--silver .shard-b,
  .burst--live.burst--silver .shard-c,
  .burst--live.burst--gold .gold-star,
  .burst--live.burst--gold .gold-rays,
  .burst--live.burst--rare .orbit-a,
  .burst--live.burst--rare .orbit-b,
  .burst--live.burst--rare .star-dot,
  .burst--live.burst--rare .constellation-line,
  .burst--live.burst--legend .legend-star,
  .burst--live.burst--legend .aurora,
  .burst--live.burst--legend .crown-tips,
  .spark {
    animation: none;
  }
}
</style>
