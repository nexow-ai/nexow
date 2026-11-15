<script setup lang="ts">
// Animated explainer for the Public API section's empty state (Backend tab).
//
// A caller sends GET at a widget's public door; the widget answers with data;
// the author's keys never leave. CSS-only motion; every animation stops under
// prefers-reduced-motion. Pure decoration — aria-hidden on the host.
</script>

<template>
  <div class="api-empty-art relative mx-auto w-full max-w-[14rem]" aria-hidden="true">
    <span class="api-empty-glow" />
    <svg
      class="api-empty-svg relative mx-auto block"
      viewBox="0 0 220 148"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <!-- Soft ambient field -->
      <ellipse
        cx="110"
        cy="78"
        rx="96"
        ry="52"
        fill="color-mix(in oklch, var(--ui-primary) 9%, transparent)"
      />

      <!-- Request path (caller → door) -->
      <path
        class="api-empty-path"
        d="M52 70 C70 70, 82 70, 94 70"
        stroke="var(--ui-primary)"
        stroke-width="1.5"
        stroke-linecap="round"
        stroke-opacity="0.28"
        fill="none"
      />
      <path
        class="api-empty-path api-empty-path--dash"
        d="M52 70 C70 70, 82 70, 94 70"
        stroke="var(--ui-primary)"
        stroke-width="1.5"
        stroke-linecap="round"
        stroke-dasharray="4 6"
        stroke-opacity="0.85"
        fill="none"
      />

      <!-- Response path (widget → door, below) -->
      <path
        class="api-empty-path"
        d="M168 70 C150 70, 138 70, 126 70"
        stroke="var(--ui-primary)"
        stroke-width="1.5"
        stroke-linecap="round"
        stroke-opacity="0.22"
        fill="none"
      />
      <path
        class="api-empty-path api-empty-path--dash api-empty-path--return"
        d="M168 70 C150 70, 138 70, 126 70"
        stroke="var(--ui-primary)"
        stroke-width="1.5"
        stroke-linecap="round"
        stroke-dasharray="4 6"
        stroke-opacity="0.7"
        fill="none"
      />

      <!-- Request pulse: caller → door -->
      <circle class="api-empty-pulse api-empty-pulse--req" r="3" fill="var(--ui-primary)">
        <animateMotion
          dur="4.8s"
          repeatCount="indefinite"
          keyPoints="0;1;1;1"
          keyTimes="0;0.28;0.5;1"
          calcMode="linear"
          path="M52 70 H110"
        />
      </circle>
      <!-- Response pulse: widget → door -->
      <circle class="api-empty-pulse api-empty-pulse--res" r="2.5" fill="var(--ui-primary)">
        <animateMotion
          dur="4.8s"
          repeatCount="indefinite"
          keyPoints="0;0;1;1"
          keyTimes="0;0.42;0.7;1"
          calcMode="linear"
          path="M168 70 H110"
        />
      </circle>

      <!-- Caller: a small code window sending the request -->
      <g class="api-empty-caller">
        <rect
          x="8"
          y="46"
          width="44"
          height="48"
          rx="9"
          fill="color-mix(in oklch, var(--ui-bg-elevated, var(--ui-bg)) 88%, transparent)"
          stroke="var(--ui-primary)"
          stroke-width="1.4"
          stroke-opacity="0.65"
        />
        <circle cx="16" cy="55" r="1.6" fill="var(--ui-primary)" fill-opacity="0.55" />
        <circle cx="21" cy="55" r="1.6" fill="var(--ui-border)" fill-opacity="0.7" />
        <circle cx="26" cy="55" r="1.6" fill="var(--ui-border)" fill-opacity="0.5" />
        <rect x="14" y="64" width="18" height="3.5" rx="1.5" fill="var(--ui-primary)" fill-opacity="0.45" />
        <rect x="14" y="71" width="26" height="3" rx="1.5" fill="var(--ui-border)" fill-opacity="0.55" />
        <rect x="14" y="77" width="20" height="3" rx="1.5" fill="var(--ui-border)" fill-opacity="0.4" />
        <circle class="api-empty-emit" cx="52" cy="70" r="5" stroke="var(--ui-primary)" stroke-width="1.2" fill="none" />
      </g>

      <!-- Center: the public API door -->
      <g class="api-empty-door">
        <circle
          cx="110"
          cy="70"
          r="18"
          fill="color-mix(in oklch, var(--ui-bg-elevated, var(--ui-bg)) 92%, transparent)"
          stroke="var(--ui-primary)"
          stroke-width="1.5"
          stroke-opacity="0.75"
        />
        <circle class="api-empty-door-ring" cx="110" cy="70" r="22" stroke="var(--ui-primary)" stroke-width="1" fill="none" />
        <!-- Webhook-style three-loop mark -->
        <path
          d="M104 64.5c-2.4 0-4.3 1.9-4.3 4.3s1.9 4.3 4.3 4.3h2.4"
          stroke="var(--ui-primary)"
          stroke-width="1.7"
          stroke-linecap="round"
          fill="none"
        />
        <path
          d="M116 75.5c2.4 0 4.3-1.9 4.3-4.3s-1.9-4.3-4.3-4.3h-2.4"
          stroke="var(--ui-primary)"
          stroke-width="1.7"
          stroke-linecap="round"
          fill="none"
        />
        <path
          d="M110 62.2v3.4M110 74.4v3.4"
          stroke="var(--ui-primary)"
          stroke-width="1.5"
          stroke-linecap="round"
        />
      </g>

      <!-- Widget: answers with data, keys stay inside -->
      <g class="api-empty-widget">
        <rect
          class="api-empty-widget-plate"
          x="168"
          y="46"
          width="44"
          height="48"
          rx="9"
          fill="color-mix(in oklch, var(--ui-bg-elevated, var(--ui-bg)) 88%, transparent)"
          stroke="var(--ui-primary)"
          stroke-width="1.4"
          stroke-opacity="0.55"
        />
        <rect x="176" y="54" width="16" height="3.5" rx="1.5" fill="var(--ui-primary)" fill-opacity="0.4" />
        <rect x="194" y="54" width="10" height="3.5" rx="1.5" fill="var(--ui-border)" fill-opacity="0.55" />
        <rect class="api-empty-bar api-empty-bar--1" x="176" y="72" width="5" height="12" rx="1.4" fill="var(--ui-primary)" fill-opacity="0.5" />
        <rect class="api-empty-bar api-empty-bar--2" x="184" y="66" width="5" height="18" rx="1.4" fill="var(--ui-primary)" fill-opacity="0.7" />
        <rect class="api-empty-bar api-empty-bar--3" x="192" y="70" width="5" height="14" rx="1.4" fill="var(--ui-primary)" fill-opacity="0.55" />
        <rect class="api-empty-bar api-empty-bar--4" x="200" y="64" width="5" height="20" rx="1.4" fill="var(--ui-primary)" fill-opacity="0.65" />
        <circle class="api-empty-react" cx="190" cy="70" r="16" stroke="var(--ui-primary)" stroke-width="1.1" fill="none" />
      </g>

      <!-- Captions -->
      <text x="30" y="108" text-anchor="middle" class="api-empty-caption">GET</text>
      <text x="110" y="108" text-anchor="middle" class="api-empty-caption">API</text>
      <text x="190" y="108" text-anchor="middle" class="api-empty-caption">{ }</text>

      <!-- Keys-stay-here chip -->
      <g class="api-empty-chip">
        <rect
          x="64"
          y="122"
          width="92"
          height="16"
          rx="8"
          fill="color-mix(in oklch, var(--ui-primary) 14%, transparent)"
          stroke="var(--ui-primary)"
          stroke-width="1"
          stroke-opacity="0.45"
        />
        <path
          d="M76 130v-2.2a4 4 0 0 1 8 0V130M74.5 130h11v5.2a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2z"
          stroke="var(--ui-primary)"
          stroke-width="1.3"
          stroke-linecap="round"
          stroke-linejoin="round"
          fill="none"
          stroke-opacity="0.9"
        />
        <path
          d="M112 127.5h32M112 132.5h22"
          stroke="var(--ui-primary)"
          stroke-width="1.4"
          stroke-linecap="round"
          stroke-opacity="0.7"
        />
      </g>
    </svg>
  </div>
</template>

<style scoped>
.api-empty-svg {
  width: 100%;
  height: auto;
  overflow: visible;
}

.api-empty-glow {
  position: absolute;
  inset: 22% 10% 28%;
  border-radius: 9999px;
  background: color-mix(in oklch, var(--ui-primary) 26%, transparent);
  filter: blur(20px);
  animation: api-empty-glow-pulse 3.6s ease-in-out infinite;
}

@keyframes api-empty-glow-pulse {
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

.api-empty-path--dash {
  animation: api-empty-dash 1.6s linear infinite;
}

.api-empty-path--return {
  animation-direction: reverse;
}

@keyframes api-empty-dash {
  to {
    stroke-dashoffset: -20;
  }
}

.api-empty-door {
  transform-origin: 110px 70px;
  animation: api-empty-door-breathe 4.8s ease-in-out infinite;
}

@keyframes api-empty-door-breathe {
  0%,
  100% {
    transform: scale(1);
  }
  28%,
  42% {
    transform: scale(1.08);
  }
}

.api-empty-door-ring {
  opacity: 0;
  transform-origin: 110px 70px;
  animation: api-empty-door-ring 4.8s ease-out infinite;
}

@keyframes api-empty-door-ring {
  0%,
  22% {
    opacity: 0;
    transform: scale(0.7);
  }
  28% {
    opacity: 0.7;
    transform: scale(0.9);
  }
  42% {
    opacity: 0;
    transform: scale(1.35);
  }
  100% {
    opacity: 0;
  }
}

.api-empty-pulse {
  opacity: 0;
}

.api-empty-pulse--req {
  animation: api-empty-pulse-req 4.8s ease-in-out infinite;
}

.api-empty-pulse--res {
  animation: api-empty-pulse-res 4.8s ease-in-out infinite;
}

@keyframes api-empty-pulse-req {
  0%,
  4% {
    opacity: 0;
  }
  8%,
  26% {
    opacity: 1;
  }
  32%,
  100% {
    opacity: 0;
  }
}

@keyframes api-empty-pulse-res {
  0%,
  42% {
    opacity: 0;
  }
  48%,
  66% {
    opacity: 0.95;
  }
  72%,
  100% {
    opacity: 0;
  }
}

.api-empty-caller {
  transform-origin: 30px 70px;
  animation: api-empty-emit-kick 4.8s ease-in-out infinite;
}

@keyframes api-empty-emit-kick {
  0%,
  4%,
  14%,
  100% {
    transform: scale(1);
  }
  8% {
    transform: scale(1.05);
  }
}

.api-empty-emit {
  opacity: 0;
  transform-origin: 52px 70px;
  animation: api-empty-emit-ring 4.8s ease-out infinite;
}

@keyframes api-empty-emit-ring {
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

.api-empty-widget-plate {
  animation: api-empty-widget-lit 4.8s ease-in-out infinite;
}

@keyframes api-empty-widget-lit {
  0%,
  36%,
  58%,
  100% {
    stroke-opacity: 0.55;
    fill: color-mix(in oklch, var(--ui-bg-elevated, var(--ui-bg)) 88%, transparent);
  }
  42%,
  52% {
    stroke-opacity: 1;
    fill: color-mix(in oklch, var(--ui-primary) 16%, var(--ui-bg-elevated, var(--ui-bg)));
  }
}

.api-empty-bar {
  transform-box: fill-box;
  transform-origin: bottom center;
  animation: api-empty-bar-bob 4.8s ease-in-out infinite;
}

.api-empty-bar--1 {
  animation-delay: 0s;
}

.api-empty-bar--2 {
  animation-delay: 0.08s;
}

.api-empty-bar--3 {
  animation-delay: 0.16s;
}

.api-empty-bar--4 {
  animation-delay: 0.24s;
}

@keyframes api-empty-bar-bob {
  0%,
  38%,
  56%,
  100% {
    transform: scaleY(1);
  }
  44% {
    transform: scaleY(1.2);
  }
}

.api-empty-react {
  opacity: 0;
  transform-origin: 190px 70px;
  animation: api-empty-react-ring 4.8s ease-out infinite;
}

@keyframes api-empty-react-ring {
  0%,
  38% {
    opacity: 0;
    transform: scale(0.5);
  }
  44% {
    opacity: 0.75;
    transform: scale(0.75);
  }
  56% {
    opacity: 0;
    transform: scale(1.35);
  }
  100% {
    opacity: 0;
  }
}

.api-empty-caption {
  fill: var(--ui-text-dimmed, var(--ui-text-muted));
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.06em;
}

.api-empty-chip {
  transform-origin: 110px 130px;
  animation: api-empty-chip-pulse 4.8s ease-in-out infinite;
}

@keyframes api-empty-chip-pulse {
  0%,
  50%,
  88%,
  100% {
    opacity: 0.6;
    transform: scale(1);
  }
  60%,
  78% {
    opacity: 1;
    transform: scale(1.04);
  }
}

@media (prefers-reduced-motion: reduce) {
  .api-empty-glow,
  .api-empty-path--dash,
  .api-empty-door,
  .api-empty-door-ring,
  .api-empty-pulse--req,
  .api-empty-pulse--res,
  .api-empty-caller,
  .api-empty-emit,
  .api-empty-widget-plate,
  .api-empty-bar,
  .api-empty-react,
  .api-empty-chip {
    animation: none;
  }

  .api-empty-pulse--req,
  .api-empty-pulse--res,
  .api-empty-emit,
  .api-empty-react,
  .api-empty-door-ring {
    opacity: 0;
  }

  .api-empty-glow {
    opacity: 0.55;
  }

  .api-empty-chip {
    opacity: 0.85;
  }

  .api-empty-widget-plate {
    stroke-opacity: 0.75;
  }
}
</style>
