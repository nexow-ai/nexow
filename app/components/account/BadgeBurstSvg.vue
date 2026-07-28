<script setup lang="ts">
// Decorative celebration SVG for badge unlocks / detail hero. Tier and prestige
// tint the strokes; rings + sparks animate unless the user prefers reduced motion.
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

const sparks = [
  { x: 50, y: 8, delay: '0s' },
  { x: 88, y: 28, delay: '0.12s' },
  { x: 92, y: 62, delay: '0.24s' },
  { x: 70, y: 90, delay: '0.08s' },
  { x: 30, y: 90, delay: '0.2s' },
  { x: 8, y: 62, delay: '0.32s' },
  { x: 12, y: 28, delay: '0.16s' },
  { x: 50, y: 94, delay: '0.28s' }
] as const
</script>

<template>
  <svg
    class="burst"
    :class="{ 'burst--live': celebrating }"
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

    <!-- Soft orbital arcs -->
    <g class="burst-orbit" fill="none" :stroke="`url(#burst-ring-${variant})`" stroke-width="1.2" stroke-linecap="round">
      <path d="M18 42 C 28 18, 72 18, 82 42" opacity="0.7" />
      <path d="M16 58 C 30 86, 70 86, 84 58" opacity="0.45" />
    </g>

    <!-- Expanding hex rings -->
    <g class="burst-rings" fill="none" :stroke="`url(#burst-ring-${variant})`" stroke-linejoin="round">
      <polygon class="ring ring-a" points="50,16 78,32 78,68 50,84 22,68 22,32" stroke-width="1.4" opacity="0.85" />
      <polygon class="ring ring-b" points="50,10 84,28 84,72 50,90 16,72 16,28" stroke-width="1" opacity="0.45" />
      <polygon class="ring ring-c" points="50,4 90,24 90,76 50,96 10,76 10,24" stroke-width="0.7" opacity="0.25" />
    </g>

    <!-- Radiating sparks -->
    <g v-if="celebrating" class="burst-sparks">
      <circle
        v-for="(spark, i) in sparks"
        :key="i"
        class="spark"
        :cx="spark.x"
        :cy="spark.y"
        r="1.6"
        :fill="colors.c"
        :style="{ '--spark-delay': spark.delay }"
      />
    </g>

    <!-- Inner diamond pulse -->
    <polygon
      class="burst-core"
      points="50,34 62,50 50,66 38,50"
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

.spark {
  transform-origin: 50px 50px;
  animation: burst-spark 1.6s ease-out infinite;
  animation-delay: var(--spark-delay, 0s);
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

@media (prefers-reduced-motion: reduce) {
  .burst--live .burst-glow,
  .burst--live .burst-orbit,
  .burst--live .ring-a,
  .burst--live .ring-b,
  .burst--live .ring-c,
  .burst--live .burst-core,
  .spark {
    animation: none;
  }
}
</style>
