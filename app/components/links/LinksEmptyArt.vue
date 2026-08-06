<script setup lang="ts">
// Animated explainer for the Links tab empty state.
//
// Shows two widgets joined by a link: a pulse leaves A, B reacts, then (two-way)
// a pulse returns. CSS-only motion; every animation stops under
// prefers-reduced-motion. Pure decoration — aria-hidden on the host.
</script>

<template>
  <div class="links-empty-art relative mx-auto w-full max-w-[11.5rem]" aria-hidden="true">
    <span class="links-empty-glow" />
    <svg
      class="links-empty-svg relative mx-auto block"
      viewBox="0 0 184 118"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <!-- Soft ambient field -->
      <ellipse
        cx="92"
        cy="58"
        rx="78"
        ry="42"
        fill="color-mix(in oklch, var(--ui-primary) 8%, transparent)"
      />

      <!-- Link path (under the widgets so cards sit on top) -->
      <path
        class="links-empty-path"
        d="M58 52 H126"
        stroke="var(--ui-primary)"
        stroke-width="1.6"
        stroke-linecap="round"
        stroke-opacity="0.35"
      />
      <path
        class="links-empty-path links-empty-path--dash"
        d="M58 52 H126"
        stroke="var(--ui-primary)"
        stroke-width="1.6"
        stroke-linecap="round"
        stroke-dasharray="4 6"
        stroke-opacity="0.85"
      />

      <!-- Center chain-link badge -->
      <g class="links-empty-badge">
        <circle
          cx="92"
          cy="52"
          r="11"
          fill="color-mix(in oklch, var(--ui-bg-elevated, var(--ui-bg)) 92%, transparent)"
          stroke="var(--ui-primary)"
          stroke-width="1.4"
          stroke-opacity="0.7"
        />
        <!-- Two interlocking chain loops -->
        <path
          d="M87.5 49.2c-1.6 0-2.9 1.3-2.9 2.9s1.3 2.9 2.9 2.9h2.2"
          stroke="var(--ui-primary)"
          stroke-width="1.7"
          stroke-linecap="round"
          fill="none"
        />
        <path
          d="M96.5 54.8c1.6 0 2.9-1.3 2.9-2.9s-1.3-2.9-2.9-2.9h-2.2"
          stroke="var(--ui-primary)"
          stroke-width="1.7"
          stroke-linecap="round"
          fill="none"
        />
      </g>

      <!-- Forward pulse A → B -->
      <circle class="links-empty-pulse links-empty-pulse--fwd" r="3.2" fill="var(--ui-primary)">
        <animateMotion
          dur="3.6s"
          repeatCount="indefinite"
          keyPoints="0;1;1;1"
          keyTimes="0;0.28;0.5;1"
          calcMode="linear"
          path="M58 52 H126"
        />
      </circle>
      <!-- Return pulse B → A (two-way) -->
      <circle class="links-empty-pulse links-empty-pulse--back" r="2.6" fill="var(--ui-primary)">
        <animateMotion
          dur="3.6s"
          repeatCount="indefinite"
          keyPoints="0;0;1;1"
          keyTimes="0;0.42;0.7;1"
          calcMode="linear"
          path="M126 52 H58"
        />
      </circle>

      <!-- Widget A (source) -->
      <g class="links-empty-widget links-empty-widget--a">
        <rect
          x="10"
          y="28"
          width="48"
          height="48"
          rx="10"
          fill="color-mix(in oklch, var(--ui-bg-elevated, var(--ui-bg)) 88%, transparent)"
          stroke="var(--ui-primary)"
          stroke-width="1.5"
          stroke-opacity="0.7"
        />
        <!-- Title bar -->
        <rect x="16" y="34" width="22" height="4" rx="2" fill="var(--ui-primary)" fill-opacity="0.45" />
        <rect x="40" y="34" width="10" height="4" rx="2" fill="var(--ui-border)" fill-opacity="0.7" />
        <!-- Mini chart bars that "emit" -->
        <rect class="links-empty-bar links-empty-bar--1" x="18" y="52" width="5" height="14" rx="1.5" fill="var(--ui-primary)" fill-opacity="0.55" />
        <rect class="links-empty-bar links-empty-bar--2" x="26" y="46" width="5" height="20" rx="1.5" fill="var(--ui-primary)" fill-opacity="0.7" />
        <rect class="links-empty-bar links-empty-bar--3" x="34" y="50" width="5" height="16" rx="1.5" fill="var(--ui-primary)" fill-opacity="0.5" />
        <rect class="links-empty-bar links-empty-bar--4" x="42" y="44" width="5" height="22" rx="1.5" fill="var(--ui-primary)" fill-opacity="0.65" />
        <!-- Emit ping -->
        <circle class="links-empty-emit" cx="58" cy="52" r="5" stroke="var(--ui-primary)" stroke-width="1.2" fill="none" />
      </g>

      <!-- Widget B (target) — reacts when the pulse arrives -->
      <g class="links-empty-widget links-empty-widget--b">
        <rect
          class="links-empty-b-plate"
          x="126"
          y="28"
          width="48"
          height="48"
          rx="10"
          fill="color-mix(in oklch, var(--ui-bg-elevated, var(--ui-bg)) 88%, transparent)"
          stroke="var(--ui-primary)"
          stroke-width="1.5"
          stroke-opacity="0.55"
        />
        <rect x="132" y="34" width="22" height="4" rx="2" fill="var(--ui-border)" fill-opacity="0.75" />
        <rect x="156" y="34" width="10" height="4" rx="2" fill="var(--ui-border)" fill-opacity="0.55" />
        <!-- Value that "updates" on react -->
        <rect class="links-empty-value" x="136" y="48" width="28" height="8" rx="2.5" fill="var(--ui-primary)" fill-opacity="0.35" />
        <rect x="136" y="60" width="18" height="4" rx="2" fill="var(--ui-border)" fill-opacity="0.55" />
        <!-- React ring -->
        <circle class="links-empty-react" cx="150" cy="52" r="18" stroke="var(--ui-primary)" stroke-width="1.2" fill="none" />
      </g>

      <!-- Captions -->
      <text x="34" y="92" text-anchor="middle" class="links-empty-caption">A</text>
      <text x="150" y="92" text-anchor="middle" class="links-empty-caption">B</text>

      <!-- Two-way chip -->
      <g class="links-empty-chip">
        <rect
          x="66"
          y="98"
          width="52"
          height="14"
          rx="7"
          fill="color-mix(in oklch, var(--ui-primary) 14%, transparent)"
          stroke="var(--ui-primary)"
          stroke-width="1"
          stroke-opacity="0.45"
        />
        <path
          d="M78 105h10M86 102l3 3-3 3M106 105h-10M98 102l-3 3 3 3"
          stroke="var(--ui-primary)"
          stroke-width="1.4"
          stroke-linecap="round"
          stroke-linejoin="round"
          fill="none"
          stroke-opacity="0.9"
        />
      </g>
    </svg>
  </div>
</template>

<style scoped>
.links-empty-svg {
  width: 100%;
  height: auto;
  overflow: visible;
}

.links-empty-glow {
  position: absolute;
  inset: 22% 10% 28%;
  border-radius: 9999px;
  background: color-mix(in oklch, var(--ui-primary) 26%, transparent);
  filter: blur(20px);
  animation: links-empty-glow-pulse 3.4s ease-in-out infinite;
}

@keyframes links-empty-glow-pulse {
  0%,
  100% {
    opacity: 0.4;
    transform: scale(0.94);
  }
  50% {
    opacity: 0.85;
    transform: scale(1.06);
  }
}

.links-empty-path--dash {
  animation: links-empty-dash 1.6s linear infinite;
}

@keyframes links-empty-dash {
  to {
    stroke-dashoffset: -20;
  }
}

.links-empty-badge {
  transform-origin: 92px 52px;
  animation: links-empty-badge-breathe 3.6s ease-in-out infinite;
}

@keyframes links-empty-badge-breathe {
  0%,
  100% {
    transform: scale(1);
  }
  28%,
  70% {
    transform: scale(1.08);
  }
}

.links-empty-pulse {
  opacity: 0;
}

.links-empty-pulse--fwd {
  animation: links-empty-pulse-fwd 3.6s ease-in-out infinite;
}

.links-empty-pulse--back {
  animation: links-empty-pulse-back 3.6s ease-in-out infinite;
}

@keyframes links-empty-pulse-fwd {
  0%,
  4% {
    opacity: 0;
  }
  8%,
  26% {
    opacity: 1;
  }
  30%,
  100% {
    opacity: 0;
  }
}

@keyframes links-empty-pulse-back {
  0%,
  42% {
    opacity: 0;
  }
  48%,
  66% {
    opacity: 0.9;
  }
  72%,
  100% {
    opacity: 0;
  }
}

.links-empty-widget--a {
  transform-origin: 34px 52px;
  animation: links-empty-emit-kick 3.6s ease-in-out infinite;
}

@keyframes links-empty-emit-kick {
  0%,
  4%,
  14%,
  100% {
    transform: scale(1);
  }
  8% {
    transform: scale(1.04);
  }
}

.links-empty-bar {
  transform-box: fill-box;
  transform-origin: bottom center;
  animation: links-empty-bar-bob 3.6s ease-in-out infinite;
}

.links-empty-bar--1 {
  animation-delay: 0s;
}

.links-empty-bar--2 {
  animation-delay: 0.08s;
}

.links-empty-bar--3 {
  animation-delay: 0.16s;
}

.links-empty-bar--4 {
  animation-delay: 0.24s;
}

@keyframes links-empty-bar-bob {
  0%,
  6%,
  20%,
  100% {
    transform: scaleY(1);
  }
  10% {
    transform: scaleY(1.18);
  }
}

.links-empty-emit {
  opacity: 0;
  transform-origin: 58px 52px;
  animation: links-empty-emit-ring 3.6s ease-out infinite;
}

@keyframes links-empty-emit-ring {
  0%,
  4% {
    opacity: 0;
    transform: scale(0.4);
  }
  8% {
    opacity: 0.8;
    transform: scale(0.7);
  }
  18% {
    opacity: 0;
    transform: scale(1.8);
  }
  100% {
    opacity: 0;
  }
}

.links-empty-b-plate {
  animation: links-empty-b-lit 3.6s ease-in-out infinite;
}

@keyframes links-empty-b-lit {
  0%,
  24%,
  42%,
  100% {
    stroke-opacity: 0.55;
    fill: color-mix(in oklch, var(--ui-bg-elevated, var(--ui-bg)) 88%, transparent);
  }
  28%,
  36% {
    stroke-opacity: 1;
    fill: color-mix(in oklch, var(--ui-primary) 16%, var(--ui-bg-elevated, var(--ui-bg)));
  }
}

.links-empty-value {
  transform-origin: 150px 52px;
  animation: links-empty-value-flip 3.6s ease-in-out infinite;
}

@keyframes links-empty-value-flip {
  0%,
  26%,
  100% {
    transform: scaleX(1);
    fill-opacity: 0.35;
  }
  30%,
  38% {
    transform: scaleX(1.12);
    fill-opacity: 0.85;
  }
}

.links-empty-react {
  opacity: 0;
  transform-origin: 150px 52px;
  animation: links-empty-react-ring 3.6s ease-out infinite;
}

@keyframes links-empty-react-ring {
  0%,
  24% {
    opacity: 0;
    transform: scale(0.5);
  }
  28% {
    opacity: 0.75;
    transform: scale(0.75);
  }
  40% {
    opacity: 0;
    transform: scale(1.35);
  }
  100% {
    opacity: 0;
  }
}

.links-empty-caption {
  fill: var(--ui-text-dimmed, var(--ui-text-muted));
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.06em;
}

.links-empty-chip {
  transform-origin: 92px 105px;
  animation: links-empty-chip-pulse 3.6s ease-in-out infinite;
}

@keyframes links-empty-chip-pulse {
  0%,
  40%,
  78%,
  100% {
    opacity: 0.55;
    transform: scale(1);
  }
  48%,
  68% {
    opacity: 1;
    transform: scale(1.04);
  }
}

@media (prefers-reduced-motion: reduce) {
  .links-empty-glow,
  .links-empty-path--dash,
  .links-empty-badge,
  .links-empty-pulse--fwd,
  .links-empty-pulse--back,
  .links-empty-widget--a,
  .links-empty-bar,
  .links-empty-emit,
  .links-empty-b-plate,
  .links-empty-value,
  .links-empty-react,
  .links-empty-chip {
    animation: none;
  }

  .links-empty-pulse--fwd,
  .links-empty-pulse--back,
  .links-empty-emit,
  .links-empty-react {
    opacity: 0;
  }

  .links-empty-glow {
    opacity: 0.55;
  }

  .links-empty-chip {
    opacity: 0.85;
  }

  .links-empty-b-plate {
    stroke-opacity: 0.75;
  }
}
</style>
