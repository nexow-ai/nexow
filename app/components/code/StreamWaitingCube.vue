<script setup lang="ts">
// Neon wireframe cube that holds the empty "waiting for the first line" slot in
// the build stage and the Copilot build card. Six SVG faces on a CSS 3D hinge so
// it tumbles in place, picks up --ui-primary, and stops under prefers-reduced-motion.
withDefaults(
  defineProps<{
    /** Edge length in CSS pixels. */
    size?: number
  }>(),
  { size: 14 }
)
</script>

<template>
  <span class="stream-cube" :style="{ '--cube': `${size}px` }" aria-hidden="true">
    <span class="stream-cube__spin">
      <svg
        v-for="face in ['front', 'back', 'right', 'left', 'top', 'bottom']"
        :key="face"
        class="stream-cube__face"
        :class="`stream-cube__face--${face}`"
        viewBox="0 0 32 32"
        fill="none"
        focusable="false"
      >
        <rect
          x="1.5"
          y="1.5"
          width="29"
          height="29"
          rx="2"
          class="stream-cube__panel"
        />
      </svg>
    </span>
  </span>
</template>

<style scoped>
.stream-cube {
  --cube: 14px;
  position: relative;
  display: inline-grid;
  width: var(--cube);
  height: var(--cube);
  flex-shrink: 0;
  place-items: center;
  perspective: calc(var(--cube) * 4);
  color: var(--ui-primary);
  filter: drop-shadow(0 0 3px color-mix(in oklch, var(--ui-primary) 55%, transparent));
}

.stream-cube__spin {
  position: relative;
  width: calc(var(--cube) * 0.72);
  height: calc(var(--cube) * 0.72);
  transform-style: preserve-3d;
  animation: stream-cube-spin 2.6s linear infinite;
}

.stream-cube__face {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  /* See-through wireframe — hidden backs would read as a solid block. */
  backface-visibility: visible;
}

.stream-cube__panel {
  fill: color-mix(in oklch, var(--ui-primary) 10%, transparent);
  stroke: currentColor;
  stroke-width: 1.6;
}

.stream-cube__face--front {
  transform: translateZ(calc(var(--cube) * 0.36));
}

.stream-cube__face--back {
  transform: rotateY(180deg) translateZ(calc(var(--cube) * 0.36));
}

.stream-cube__face--right {
  transform: rotateY(90deg) translateZ(calc(var(--cube) * 0.36));
}

.stream-cube__face--left {
  transform: rotateY(-90deg) translateZ(calc(var(--cube) * 0.36));
}

.stream-cube__face--top {
  transform: rotateX(90deg) translateZ(calc(var(--cube) * 0.36));
}

.stream-cube__face--bottom {
  transform: rotateX(-90deg) translateZ(calc(var(--cube) * 0.36));
}

.stream-cube__face--top .stream-cube__panel,
.stream-cube__face--front .stream-cube__panel {
  fill: color-mix(in oklch, var(--ui-primary) 22%, transparent);
}

@keyframes stream-cube-spin {
  0% {
    transform: rotateX(-22deg) rotateY(0deg);
  }
  100% {
    transform: rotateX(-22deg) rotateY(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .stream-cube__spin {
    animation: none;
    transform: rotateX(-22deg) rotateY(35deg);
  }
}
</style>
