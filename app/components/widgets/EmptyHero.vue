<script setup lang="ts">
// Empty-widget hero: animated illustration + title inviting the user to describe
// their first widget — or to browse the marketplace catalogue instead of
// generating. Decorative motion honours prefers-reduced-motion.
defineProps<{ disabled?: boolean }>()

const { openLibraryTab } = useWidgetLibrary()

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

function randomDrift(max: number) {
  return {
    x: `${randomBetween(-max, max)}px`,
    y: `${randomBetween(-max, max)}px`,
  }
}

const BALL_COUNTS = [3, 4, 5] as const

function glowSize(index: number) {
  return 110 + index * 55
}

function glowBlur(index: number) {
  return 26 + index * 10
}

const ballCount = BALL_COUNTS[Math.floor(Math.random() * BALL_COUNTS.length)]!

const glowBalls = Array.from({ length: ballCount }, (_, index) => {
  const maxDrift = 22 + index * 14
  const d1 = randomDrift(maxDrift)
  const d2 = randomDrift(maxDrift)
  const d3 = randomDrift(maxDrift)
  return {
    color: pickRandom(GLOW_COLORS),
    left: randomBetween(2, 78),
    top: randomBetween(2, 78),
    size: glowSize(index),
    blur: glowBlur(index),
    duration: randomBetween(4, 8),
    delay: randomBetween(0, 2),
    d1,
    d2,
    d3,
  }
})

const svgAccent = {
  primary: pickRandom(GLOW_COLORS),
  secondary: pickRandom(GLOW_COLORS),
  tertiary: pickRandom(GLOW_COLORS),
}

const ctaGradient = {
  from: pickRandom(GLOW_COLORS),
  to: pickRandom(GLOW_COLORS),
}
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
        '--glow-dx1': ball.d1.x,
        '--glow-dy1': ball.d1.y,
        '--glow-dx2': ball.d2.x,
        '--glow-dy2': ball.d2.y,
        '--glow-dx3': ball.d3.x,
        '--glow-dy3': ball.d3.y,
        animationDuration: `${ball.duration}s`,
        animationDelay: `${ball.delay}s`,
      }"
    />

    <div
      class="empty-hero-art relative mb-5"
      aria-hidden="true"
      :style="{
        '--empty-hero-accent': svgAccent.primary,
        '--empty-hero-accent-alt': svgAccent.secondary,
        '--empty-hero-accent-alt2': svgAccent.tertiary,
      }"
    >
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
          stroke="var(--empty-hero-accent)"
          stroke-width="1.5"
          stroke-opacity="0.55"
        />
        <rect x="56" y="60" width="28" height="4" rx="2" fill="var(--empty-hero-accent)" fill-opacity="0.35" />
        <rect x="56" y="70" width="48" height="3" rx="1.5" fill="var(--ui-border)" fill-opacity="0.7" />
        <rect x="56" y="78" width="40" height="3" rx="1.5" fill="var(--ui-border)" fill-opacity="0.5" />
        <rect x="56" y="86" width="32" height="3" rx="1.5" fill="var(--ui-border)" fill-opacity="0.35" />

        <!-- Sparkle orbit particles -->
        <g class="empty-hero-spark empty-hero-spark--1">
          <circle cx="80" cy="26" r="3" fill="var(--empty-hero-accent)" fill-opacity="0.9" />
          <path d="M80 22v2M80 28v2M76 26h2M82 26h2" stroke="var(--empty-hero-accent)" stroke-width="1" stroke-linecap="round" />
        </g>
        <g class="empty-hero-spark empty-hero-spark--2">
          <circle cx="134" cy="80" r="2.5" fill="var(--empty-hero-accent-alt)" fill-opacity="0.85" />
        </g>
        <g class="empty-hero-spark empty-hero-spark--3">
          <circle cx="26" cy="80" r="2.5" fill="var(--empty-hero-accent-alt2)" fill-opacity="0.85" />
        </g>
        <g class="empty-hero-spark empty-hero-spark--4">
          <circle cx="80" cy="134" r="2" fill="var(--empty-hero-accent)" fill-opacity="0.7" />
        </g>

        <!-- Magic wand -->
        <g class="empty-hero-wand">
          <path
            d="M108 38 L92 54"
            stroke="var(--empty-hero-accent)"
            stroke-width="2.5"
            stroke-linecap="round"
          />
          <path
            d="M110 36 L114 32 L118 36 L114 40 Z"
            fill="var(--empty-hero-accent)"
            fill-opacity="0.9"
          />
          <circle cx="90" cy="56" r="4" fill="var(--empty-hero-accent-alt)" fill-opacity="0.5" class="empty-hero-wand-glow" />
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
        :class="disabled ? 'border-default text-dimmed' : 'empty-hero-cta--live'"
        :style="disabled ? undefined : {
          '--empty-hero-cta-from': ctaGradient.from,
          '--empty-hero-cta-to': ctaGradient.to,
        }"
      >
        <UIcon name="i-lucide-wand-sparkles" class="empty-hero-cta-icon size-3.5" />
        <span class="empty-hero-cta-label">{{ $t('widget.emptyHeroCta') }}</span>
      </span>
      <!-- Search-before-create's front door: browse the catalogue instead of
           generating. stop: the hero itself opens the prompt on click. -->
      <button
        type="button"
        class="mt-0.5 inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-medium text-muted transition-colors hover:bg-elevated/70 hover:text-highlighted focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
        @click.stop="openLibraryTab('marketplace')"
      >
        <UIcon name="i-lucide-store" class="size-3.5" />
        {{ $t('widget.emptyHeroBrowse') }}
      </button>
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
  will-change: transform;
  animation: empty-hero-glow-drift ease-in-out infinite;
}

@keyframes empty-hero-glow-drift {
  0%,
  100% {
    transform: translate(0, 0);
  }
  25% {
    transform: translate(var(--glow-dx1), var(--glow-dy1));
  }
  50% {
    transform: translate(var(--glow-dx2), var(--glow-dy2));
  }
  75% {
    transform: translate(var(--glow-dx3), var(--glow-dy3));
  }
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
  border-color: transparent;
  background:
    linear-gradient(
      color-mix(in srgb, var(--empty-hero-cta-from) 14%, transparent),
      color-mix(in srgb, var(--empty-hero-cta-to) 14%, transparent)
    )
    padding-box,
    linear-gradient(135deg, var(--empty-hero-cta-from), var(--empty-hero-cta-to)) border-box;
}

.empty-hero-cta-icon {
  color: #fff;
}

.empty-hero-cta-label {
  color: #fff;
}

button:not(:disabled):hover .empty-hero-cta--live,
button:not(:disabled):focus-visible .empty-hero-cta--live {
  background:
    linear-gradient(
      color-mix(in srgb, var(--empty-hero-cta-from) 24%, transparent),
      color-mix(in srgb, var(--empty-hero-cta-to) 24%, transparent)
    )
    padding-box,
    linear-gradient(135deg, var(--empty-hero-cta-from), var(--empty-hero-cta-to)) border-box;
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
  .empty-hero-glow,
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
