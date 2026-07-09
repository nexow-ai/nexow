<script setup lang="ts">
// Empty-widget hero: animated illustration + title inviting the user to describe
// their first widget. Decorative motion honours prefers-reduced-motion.
defineProps<{ disabled?: boolean }>()

const GLOW_COLORS = [
  '#ec4899', // pink
  '#ef4444', // red
  '#22c55e', // green
  '#3b82f6', // blue
  '#84cc16', // lime
  '#a855f7', // violet
  '#22d3ee', // cyan
  '#f97316', // orange
  '#eab308', // yellow
] as const

function pickRandom<T>(items: readonly T[]): T {
  return items[Math.floor(Math.random() * items.length)]!
}

function randomBetween(min: number, max: number): number {
  return min + Math.random() * (max - min)
}

const GLOW_SIZES = [110, 165, 230] as const
const GLOW_BLUR = [26, 36, 48] as const

const glowBalls = Array.from({ length: 3 }, (_, index) => ({
  color: pickRandom(GLOW_COLORS),
  left: randomBetween(2, 78),
  top: randomBetween(2, 78),
  size: GLOW_SIZES[index]!,
  blur: GLOW_BLUR[index]!,
}))
</script>

<template>
  <div class="empty-hero relative flex h-full w-full flex-col items-center justify-center overflow-hidden px-6 py-8 text-center">
    <span
      v-for="(ball, index) in glowBalls"
      :key="index"
      class="empty-hero-glow"
      aria-hidden="true"
      :style="{
        left: `${ball.left}%`,
        top: `${ball.top}%`,
        background: ball.color,
        width: `${ball.size}px`,
        height: `${ball.size}px`,
        filter: `blur(${ball.blur}px)`,
      }"
    />

    <div class="empty-hero-art relative mb-5" aria-hidden="true">
      <svg
        class="empty-hero-svg"
        viewBox="0 0 160 160"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
      >
        <!-- Orbit guide -->
        <circle
          cx="80"
          cy="80"
          r="54"
          stroke="var(--ui-border)"
          stroke-width="1"
          stroke-opacity="0.45"
          stroke-dasharray="4 8"
          class="empty-hero-orbit"
        />

        <!-- Widget frame -->
        <rect
          x="48"
          y="52"
          width="64"
          height="48"
          rx="10"
          class="empty-hero-frame"
          stroke="var(--ui-primary)"
          stroke-width="1.5"
          stroke-opacity="0.55"
        />
        <rect x="56" y="60" width="28" height="4" rx="2" fill="var(--ui-primary)" fill-opacity="0.35" />
        <rect x="56" y="70" width="48" height="3" rx="1.5" fill="var(--ui-border)" fill-opacity="0.7" />
        <rect x="56" y="78" width="40" height="3" rx="1.5" fill="var(--ui-border)" fill-opacity="0.5" />
        <rect x="56" y="86" width="32" height="3" rx="1.5" fill="var(--ui-border)" fill-opacity="0.35" />

        <!-- Sparkle orbit particles -->
        <g class="empty-hero-spark empty-hero-spark--1">
          <circle cx="80" cy="26" r="3" fill="var(--ui-primary)" fill-opacity="0.9" />
          <path d="M80 22v2M80 28v2M76 26h2M82 26h2" stroke="var(--ui-primary)" stroke-width="1" stroke-linecap="round" />
        </g>
        <g class="empty-hero-spark empty-hero-spark--2">
          <circle cx="134" cy="80" r="2.5" fill="#a855f7" fill-opacity="0.85" />
        </g>
        <g class="empty-hero-spark empty-hero-spark--3">
          <circle cx="26" cy="80" r="2.5" fill="#22d3ee" fill-opacity="0.85" />
        </g>
        <g class="empty-hero-spark empty-hero-spark--4">
          <circle cx="80" cy="134" r="2" fill="var(--ui-primary)" fill-opacity="0.7" />
        </g>

        <!-- Magic wand -->
        <g class="empty-hero-wand">
          <path
            d="M108 38 L92 54"
            stroke="var(--ui-primary)"
            stroke-width="2.5"
            stroke-linecap="round"
          />
          <path
            d="M110 36 L114 32 L118 36 L114 40 Z"
            fill="var(--ui-primary)"
            fill-opacity="0.9"
          />
          <circle cx="90" cy="56" r="4" fill="#a855f7" fill-opacity="0.5" class="empty-hero-wand-glow" />
        </g>
      </svg>
    </div>

    <div class="empty-hero-copy relative flex max-w-[18rem] flex-col items-center gap-2">
      <h3 class="empty-hero-title text-lg font-semibold tracking-tight text-highlighted sm:text-xl">
        {{ $t('widget.emptyHeroTitle') }}
      </h3>
      <p class="text-xs leading-relaxed text-muted sm:text-sm">
        {{ $t('widget.emptyHeroSubtitle') }}
      </p>
      <span
        class="empty-hero-cta mt-1 inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-medium transition-colors"
        :class="disabled ? 'border-default text-dimmed' : 'border-primary/40 text-primary empty-hero-cta--live'"
      >
        <UIcon name="i-lucide-wand-sparkles" class="size-3.5" />
        {{ $t('widget.emptyHeroCta') }}
      </span>
    </div>
  </div>
</template>

<style scoped>
.empty-hero {
  animation: empty-hero-in 0.55s cubic-bezier(0.22, 1, 0.36, 1) both;
}

@keyframes empty-hero-in {
  from {
    opacity: 0;
    transform: scale(0.97);
  }
  to {
    opacity: 1;
    transform: none;
  }
}

.empty-hero-glow {
  position: absolute;
  border-radius: 999px;
  opacity: 0.45;
  pointer-events: none;
}

.empty-hero-art {
  width: min(9.5rem, 42vw);
  aspect-ratio: 1;
}

.empty-hero-svg {
  width: 100%;
  height: 100%;
  overflow: visible;
}

.empty-hero-frame {
  fill: color-mix(in oklch, var(--ui-bg-elevated) 88%, transparent);
  animation: frame-breathe 4s ease-in-out infinite;
}

@keyframes frame-breathe {
  0%,
  100% {
    transform: translateY(0);
    stroke-opacity: 0.55;
  }
  50% {
    transform: translateY(-2px);
    stroke-opacity: 0.85;
  }
}

.empty-hero-orbit {
  transform-origin: 80px 80px;
  animation: orbit-spin 24s linear infinite;
}

@keyframes orbit-spin {
  to {
    transform: rotate(360deg);
  }
}

.empty-hero-spark {
  transform-origin: 80px 80px;
  animation: orbit-spin 24s linear infinite;
}

.empty-hero-spark--1 {
  animation-duration: 18s;
}

.empty-hero-spark--2 {
  animation-duration: 22s;
  animation-direction: reverse;
}

.empty-hero-spark--3 {
  animation-duration: 20s;
}

.empty-hero-spark--4 {
  animation-duration: 26s;
  animation-direction: reverse;
}

.empty-hero-wand {
  transform-origin: 100px 44px;
  animation: wand-sway 3.5s ease-in-out infinite;
}

@keyframes wand-sway {
  0%,
  100% {
    transform: rotate(-6deg);
  }
  50% {
    transform: rotate(8deg);
  }
}

.empty-hero-wand-glow {
  animation: wand-pulse 2s ease-in-out infinite;
}

@keyframes wand-pulse {
  0%,
  100% {
    r: 4;
    opacity: 0.5;
  }
  50% {
    r: 6;
    opacity: 0.85;
  }
}

.empty-hero-title {
  animation: copy-in 0.6s cubic-bezier(0.22, 1, 0.36, 1) 0.08s both;
}

.empty-hero-copy p {
  animation: copy-in 0.6s cubic-bezier(0.22, 1, 0.36, 1) 0.14s both;
}

.empty-hero-cta {
  animation: copy-in 0.6s cubic-bezier(0.22, 1, 0.36, 1) 0.2s both;
}

@keyframes copy-in {
  from {
    opacity: 0;
    transform: translateY(6px);
  }
  to {
    opacity: 1;
    transform: none;
  }
}

.empty-hero-cta--live {
  background: color-mix(in oklch, var(--ui-primary) 10%, transparent);
}

button:not(:disabled):hover .empty-hero-cta--live,
button:not(:disabled):focus-visible .empty-hero-cta--live {
  background: color-mix(in oklch, var(--ui-primary) 18%, transparent);
  border-color: color-mix(in oklch, var(--ui-primary) 55%, var(--ui-border));
}

button:not(:disabled):hover .empty-hero-art,
button:not(:disabled):focus-visible .empty-hero-art {
  transform: scale(1.03);
  transition: transform 0.35s cubic-bezier(0.22, 1, 0.36, 1);
}

.empty-hero-art {
  transition: transform 0.35s cubic-bezier(0.22, 1, 0.36, 1);
}

@media (prefers-reduced-motion: reduce) {
  .empty-hero,
  .empty-hero-title,
  .empty-hero-copy p,
  .empty-hero-cta,
  .empty-hero-frame,
  .empty-hero-orbit,
  .empty-hero-spark,
  .empty-hero-wand,
  .empty-hero-wand-glow {
    animation: none !important;
  }

  button:not(:disabled):hover .empty-hero-art,
  button:not(:disabled):focus-visible .empty-hero-art {
    transform: none;
  }
}
</style>
