<script setup lang="ts">
// Decorative celebration SVG for the post-onboarding 100k-credits modal.
// Coins + gift burst with orbiting sparks; quiet when celebrating is false
// (detail reuse) or the user prefers reduced motion.
const props = withDefaults(defineProps<{
  celebrating?: boolean
}>(), {
  celebrating: true
})

const sparks = [
  { x: 50, y: 6, delay: '0s', r: 1.7 },
  { x: 82, y: 18, delay: '0.08s', r: 1.4 },
  { x: 94, y: 42, delay: '0.18s', r: 1.6 },
  { x: 88, y: 72, delay: '0.12s', r: 1.3 },
  { x: 68, y: 92, delay: '0.26s', r: 1.5 },
  { x: 32, y: 92, delay: '0.16s', r: 1.4 },
  { x: 12, y: 72, delay: '0.3s', r: 1.5 },
  { x: 6, y: 42, delay: '0.2s', r: 1.6 },
  { x: 18, y: 18, delay: '0.1s', r: 1.3 },
  { x: 50, y: 96, delay: '0.05s', r: 1.2 }
]
</script>

<template>
  <svg
    class="bonus-burst"
    :class="{ 'bonus-burst--live': celebrating }"
    viewBox="0 0 100 100"
    aria-hidden="true"
    focusable="false"
  >
    <defs>
      <radialGradient id="bonus-glow" cx="50%" cy="42%" r="55%">
        <stop offset="0%" stop-color="#6ee7b7" stop-opacity="0.55" />
        <stop offset="55%" stop-color="#34d399" stop-opacity="0.18" />
        <stop offset="100%" stop-color="#34d399" stop-opacity="0" />
      </radialGradient>
      <linearGradient id="bonus-coin" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#fde68a" />
        <stop offset="45%" stop-color="#fbbf24" />
        <stop offset="100%" stop-color="#d97706" />
      </linearGradient>
      <linearGradient id="bonus-ribbon" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="#34d399" />
        <stop offset="100%" stop-color="#10b981" />
      </linearGradient>
    </defs>

    <circle class="glow" cx="50" cy="50" r="42" fill="url(#bonus-glow)" />

    <circle class="ring ring-a" cx="50" cy="50" r="38" />
    <circle class="ring ring-b" cx="50" cy="50" r="30" />

    <!-- Orbiting coin chips -->
    <g class="orbit">
      <ellipse cx="22" cy="34" rx="5.5" ry="5.5" fill="url(#bonus-coin)" opacity="0.95" />
      <ellipse cx="78" cy="30" rx="4.5" ry="4.5" fill="url(#bonus-coin)" opacity="0.9" />
      <ellipse cx="74" cy="68" rx="5" ry="5" fill="url(#bonus-coin)" opacity="0.92" />
      <ellipse cx="26" cy="70" rx="4" ry="4" fill="url(#bonus-coin)" opacity="0.88" />
    </g>

    <!-- Gift box -->
    <g class="gift">
      <rect x="34" y="42" width="32" height="26" rx="3.5" fill="#059669" />
      <rect x="34" y="42" width="32" height="8" rx="2" fill="#10b981" />
      <rect x="47.5" y="42" width="5" height="26" fill="url(#bonus-ribbon)" />
      <rect x="34" y="50" width="32" height="5" fill="url(#bonus-ribbon)" />
      <!-- Bow -->
      <path
        d="M50 42 C44 34, 36 36, 38 42 C42 40, 46 42, 50 42 C54 42, 58 40, 62 42 C64 36, 56 34, 50 42 Z"
        fill="#34d399"
      />
      <circle cx="50" cy="42" r="2.2" fill="#a7f3d0" />
    </g>

    <!-- Center coin stamp -->
    <g class="stamp">
      <circle cx="50" cy="58" r="9" fill="url(#bonus-coin)" stroke="#fef3c7" stroke-width="1.2" />
      <text
        x="50"
        y="61.5"
        text-anchor="middle"
        font-size="9"
        font-weight="700"
        fill="#78350f"
        font-family="ui-sans-serif, system-ui, sans-serif"
      >₵</text>
    </g>

    <g v-if="celebrating" class="sparks">
      <circle
        v-for="(s, i) in sparks"
        :key="i"
        class="spark"
        :cx="s.x"
        :cy="s.y"
        :r="s.r"
        :style="{ animationDelay: s.delay }"
      />
    </g>
  </svg>
</template>

<style scoped>
.bonus-burst {
  display: block;
  width: 100%;
  height: 100%;
  overflow: visible;
}

.ring {
  fill: none;
  stroke: color-mix(in oklch, #34d399 55%, transparent);
  stroke-width: 1.2;
}

.ring-b {
  stroke: color-mix(in oklch, #fbbf24 40%, transparent);
  stroke-dasharray: 4 6;
}

.spark {
  fill: #fde68a;
  opacity: 0.85;
}

.bonus-burst--live .glow {
  animation: bonus-pulse 1.6s ease-in-out infinite alternate;
}

.bonus-burst--live .ring-a {
  animation: bonus-halo 1.4s ease-out both;
  transform-origin: 50% 50%;
}

.bonus-burst--live .ring-b {
  animation: bonus-spin 12s linear infinite;
  transform-origin: 50% 50%;
}

.bonus-burst--live .orbit {
  animation: bonus-orbit 8s linear infinite;
  transform-origin: 50% 50%;
}

.bonus-burst--live .gift {
  animation: bonus-pop 0.55s cubic-bezier(0.2, 1.4, 0.4, 1) both;
  transform-origin: 50% 58%;
}

.bonus-burst--live .stamp {
  animation: bonus-coin 0.7s 0.12s cubic-bezier(0.2, 1.5, 0.4, 1) both;
  transform-origin: 50% 58%;
}

.bonus-burst--live .spark {
  animation: bonus-spark 1.1s ease-out both infinite;
}

@keyframes bonus-pulse {
  from { opacity: 0.7; transform: scale(0.96); }
  to { opacity: 1; transform: scale(1.04); }
}

@keyframes bonus-halo {
  from { opacity: 0.95; transform: scale(0.72); }
  to { opacity: 0.55; transform: scale(1.08); }
}

@keyframes bonus-spin {
  to { transform: rotate(360deg); }
}

@keyframes bonus-orbit {
  to { transform: rotate(-360deg); }
}

@keyframes bonus-pop {
  from { opacity: 0; transform: scale(0.4) translateY(8px); }
  to { opacity: 1; transform: none; }
}

@keyframes bonus-coin {
  from { opacity: 0; transform: scale(0.2) rotate(-30deg); }
  to { opacity: 1; transform: none; }
}

@keyframes bonus-spark {
  0% { opacity: 0; transform: scale(0.4); }
  35% { opacity: 1; transform: scale(1.2); }
  100% { opacity: 0.35; transform: scale(0.8); }
}

@media (prefers-reduced-motion: reduce) {
  .bonus-burst--live .glow,
  .bonus-burst--live .ring-a,
  .bonus-burst--live .ring-b,
  .bonus-burst--live .orbit,
  .bonus-burst--live .gift,
  .bonus-burst--live .stamp,
  .bonus-burst--live .spark {
    animation: none;
  }
  .sparks { display: none; }
}
</style>
