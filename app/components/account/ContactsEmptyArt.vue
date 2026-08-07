<script setup lang="ts">
// Animated explainer for Account → Contacts empty state.
//
// Three people orbit a shared center: you, a friend, and family — soft pulses
// travel between them while tag chips (heart / house) gently appear. CSS-only
// motion; every animation stops under prefers-reduced-motion. Pure decoration.
</script>

<template>
  <div class="contacts-empty-art relative mx-auto w-full max-w-[14rem]" aria-hidden="true">
    <span class="contacts-empty-glow" />
    <svg
      class="contacts-empty-svg relative mx-auto block"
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

      <!-- Connection arcs -->
      <path
        class="contacts-empty-path"
        d="M70 88 C88 48, 132 48, 150 88"
        stroke="var(--ui-primary)"
        stroke-width="1.5"
        stroke-linecap="round"
        stroke-opacity="0.28"
        fill="none"
      />
      <path
        class="contacts-empty-path contacts-empty-path--dash"
        d="M70 88 C88 48, 132 48, 150 88"
        stroke="var(--ui-primary)"
        stroke-width="1.5"
        stroke-linecap="round"
        stroke-dasharray="4 7"
        stroke-opacity="0.8"
        fill="none"
      />
      <path
        class="contacts-empty-path"
        d="M70 88 C92 118, 128 118, 150 88"
        stroke="var(--ui-primary)"
        stroke-width="1.3"
        stroke-linecap="round"
        stroke-opacity="0.18"
        fill="none"
      />

      <!-- Traveling pulses along the top arc -->
      <circle class="contacts-empty-pulse contacts-empty-pulse--a" r="3" fill="var(--ui-primary)">
        <animateMotion
          dur="4s"
          repeatCount="indefinite"
          keyPoints="0;1;1;1"
          keyTimes="0;0.35;0.55;1"
          calcMode="linear"
          path="M70 88 C88 48, 132 48, 150 88"
        />
      </circle>
      <circle class="contacts-empty-pulse contacts-empty-pulse--b" r="2.4" fill="var(--ui-primary)">
        <animateMotion
          dur="4s"
          repeatCount="indefinite"
          keyPoints="0;0;1;1"
          keyTimes="0;0.4;0.75;1"
          calcMode="linear"
          path="M150 88 C132 48, 88 48, 70 88"
        />
      </circle>

      <!-- Center "you" avatar -->
      <g class="contacts-empty-you">
        <circle
          cx="110"
          cy="62"
          r="22"
          fill="color-mix(in oklch, var(--ui-bg-elevated, var(--ui-bg)) 94%, transparent)"
          stroke="var(--ui-primary)"
          stroke-width="1.6"
          stroke-opacity="0.75"
        />
        <circle cx="110" cy="55" r="6.5" fill="var(--ui-primary)" fill-opacity="0.85" />
        <path
          d="M96 76c2.5-8 25.5-8 28 0"
          stroke="var(--ui-primary)"
          stroke-width="3.2"
          stroke-linecap="round"
          fill="none"
          opacity="0.85"
        />
      </g>

      <!-- Friend (left) -->
      <g class="contacts-empty-person contacts-empty-person--friend">
        <circle
          cx="52"
          cy="98"
          r="16"
          fill="color-mix(in oklch, var(--ui-bg-elevated, var(--ui-bg)) 94%, transparent)"
          stroke="#10b981"
          stroke-width="1.5"
          stroke-opacity="0.8"
        />
        <circle cx="52" cy="93" r="4.5" fill="#10b981" fill-opacity="0.9" />
        <path
          d="M42 108c1.8-5.5 18.2-5.5 20 0"
          stroke="#10b981"
          stroke-width="2.4"
          stroke-linecap="round"
          fill="none"
          opacity="0.9"
        />
      </g>

      <!-- Family (right) -->
      <g class="contacts-empty-person contacts-empty-person--family">
        <circle
          cx="168"
          cy="98"
          r="16"
          fill="color-mix(in oklch, var(--ui-bg-elevated, var(--ui-bg)) 94%, transparent)"
          stroke="#f59e0b"
          stroke-width="1.5"
          stroke-opacity="0.85"
        />
        <circle cx="168" cy="93" r="4.5" fill="#f59e0b" fill-opacity="0.9" />
        <path
          d="M158 108c1.8-5.5 18.2-5.5 20 0"
          stroke="#f59e0b"
          stroke-width="2.4"
          stroke-linecap="round"
          fill="none"
          opacity="0.9"
        />
      </g>

      <!-- Tag chips floating above people -->
      <g class="contacts-empty-chip contacts-empty-chip--heart">
        <rect
          x="34"
          y="62"
          width="36"
          height="16"
          rx="8"
          fill="color-mix(in oklch, #10b981 18%, var(--ui-bg))"
          stroke="#10b981"
          stroke-width="1"
          stroke-opacity="0.55"
        />
        <path
          d="M46 72.2c0-1.6 1.2-2.8 2.7-2.8 1 0 1.7.5 2.3 1.3.6-.8 1.3-1.3 2.3-1.3 1.5 0 2.7 1.2 2.7 2.8 0 2.6-3.2 4.6-5 5.7-1.8-1.1-5-3.1-5-5.7z"
          fill="#10b981"
          fill-opacity="0.9"
        />
      </g>
      <g class="contacts-empty-chip contacts-empty-chip--house">
        <rect
          x="150"
          y="62"
          width="36"
          height="16"
          rx="8"
          fill="color-mix(in oklch, #f59e0b 18%, var(--ui-bg))"
          stroke="#f59e0b"
          stroke-width="1"
          stroke-opacity="0.55"
        />
        <path
          d="M160 74v-3.2l8-5.4 8 5.4V74h-4.2v-3.2h-7.6V74H160z"
          fill="#f59e0b"
          fill-opacity="0.9"
        />
      </g>
    </svg>
  </div>
</template>

<style scoped>
.contacts-empty-glow {
  pointer-events: none;
  position: absolute;
  inset: 12% 8% 18%;
  border-radius: 9999px;
  background: radial-gradient(
    ellipse at center,
    color-mix(in oklch, var(--ui-primary) 22%, transparent),
    transparent 70%
  );
  filter: blur(10px);
  animation: contacts-empty-glow-breathe 4s ease-in-out infinite;
}

@keyframes contacts-empty-glow-breathe {
  0%,
  100% {
    opacity: 0.55;
    transform: scale(1);
  }
  50% {
    opacity: 0.9;
    transform: scale(1.06);
  }
}

.contacts-empty-path--dash {
  animation: contacts-empty-dash 1.8s linear infinite;
}

@keyframes contacts-empty-dash {
  to {
    stroke-dashoffset: -22;
  }
}

.contacts-empty-you {
  transform-origin: 110px 62px;
  animation: contacts-empty-you-breathe 4s ease-in-out infinite;
}

@keyframes contacts-empty-you-breathe {
  0%,
  100% {
    transform: scale(1);
  }
  40% {
    transform: scale(1.05);
  }
}

.contacts-empty-person--friend {
  transform-origin: 52px 98px;
  animation: contacts-empty-bob 4s ease-in-out infinite;
}

.contacts-empty-person--family {
  transform-origin: 168px 98px;
  animation: contacts-empty-bob 4s ease-in-out infinite 0.35s;
}

@keyframes contacts-empty-bob {
  0%,
  100% {
    transform: translateY(0);
  }
  50% {
    transform: translateY(-3px);
  }
}

.contacts-empty-pulse {
  opacity: 0;
}

.contacts-empty-pulse--a {
  animation: contacts-empty-pulse-a 4s ease-in-out infinite;
}

.contacts-empty-pulse--b {
  animation: contacts-empty-pulse-b 4s ease-in-out infinite;
}

@keyframes contacts-empty-pulse-a {
  0%,
  4% {
    opacity: 0;
  }
  10%,
  32% {
    opacity: 1;
  }
  38%,
  100% {
    opacity: 0;
  }
}

@keyframes contacts-empty-pulse-b {
  0%,
  40% {
    opacity: 0;
  }
  48%,
  70% {
    opacity: 0.9;
  }
  78%,
  100% {
    opacity: 0;
  }
}

.contacts-empty-chip--heart {
  transform-origin: 52px 70px;
  animation: contacts-empty-chip-float 4s ease-in-out infinite;
}

.contacts-empty-chip--house {
  transform-origin: 168px 70px;
  animation: contacts-empty-chip-float 4s ease-in-out infinite 0.5s;
}

@keyframes contacts-empty-chip-float {
  0%,
  100% {
    transform: translateY(0);
    opacity: 0.85;
  }
  50% {
    transform: translateY(-4px);
    opacity: 1;
  }
}

@media (prefers-reduced-motion: reduce) {
  .contacts-empty-glow,
  .contacts-empty-path--dash,
  .contacts-empty-you,
  .contacts-empty-person--friend,
  .contacts-empty-person--family,
  .contacts-empty-pulse--a,
  .contacts-empty-pulse--b,
  .contacts-empty-chip--heart,
  .contacts-empty-chip--house {
    animation: none;
  }

  .contacts-empty-pulse {
    opacity: 0;
  }

  .contacts-empty-glow {
    opacity: 0.65;
  }
}
</style>
