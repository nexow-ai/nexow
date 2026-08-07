<script setup lang="ts">
// The hexagon medallion shared by every reputation surface: tier-colored for
// badges (bronze/silver/gold, gray when locked), rare/legend for prestige
// medals, and level-colored for the score header (platinum/legend included).
// Earned variants carry the periodic shine sweep; `--d` on the host staggers it.
const props = withDefaults(defineProps<{
  icon: string
  variant?: 'locked' | 'bronze' | 'silver' | 'gold' | 'platinum' | 'rare' | 'legend'
  size?: 'sm' | 'md' | 'lg' | 'xl'
}>(), {
  variant: 'locked',
  size: 'md'
})

const SIZE_CLASSES = {
  sm: ['size-7', 'size-3.5'],
  md: ['size-11', 'size-5'],
  lg: ['size-14', 'size-6'],
  xl: ['size-20', 'size-9']
} as const

const boxClass = computed(() => SIZE_CLASSES[props.size][0])
const iconClass = computed(() => SIZE_CLASSES[props.size][1])
</script>

<template>
  <span
    class="hex relative flex shrink-0 items-center justify-center overflow-hidden"
    :class="[`hex--${variant}`, boxClass]"
  >
    <UIcon :name="icon" class="relative" :class="iconClass" />
    <span v-if="variant !== 'locked'" class="hex-shine absolute inset-0" aria-hidden="true" />
  </span>
</template>

<style scoped>
.hex {
  clip-path: polygon(50% 0%, 93% 25%, 93% 75%, 50% 100%, 7% 75%, 7% 25%);
  background: color-mix(in oklch, var(--ui-bg-elevated) 85%, transparent);
  color: var(--ui-text-dimmed);
  transition: filter 0.2s ease;
}

@media (hover: hover) {
  button:hover > .hex,
  .group:hover .hex {
    filter: brightness(1.06);
  }

  button:active > .hex,
  .group:active .hex {
    filter: brightness(0.96);
  }
}

.hex--bronze {
  background: linear-gradient(140deg, #cd9a67, #8c5a2b);
  color: #fff7ec;
}

.hex--silver {
  background: linear-gradient(140deg, #d9dee6, #8e99a8);
  color: #232a33;
}

.hex--gold {
  background: linear-gradient(140deg, #f2ca55, #c98f1b);
  color: #3d2b05;
}

.hex--platinum {
  background: linear-gradient(140deg, #9be3e0, #4d9aa8);
  color: #0d2b30;
}

.hex--rare {
  background: linear-gradient(140deg, #6eb6f5, #2f6fd6);
  color: #eff6ff;
}

.hex--legend {
  background: linear-gradient(140deg, #c6a6f5, #7c4dd8);
  color: #f6efff;
}

/* Earned-badge shine: a soft highlight sweeping across the medallion. */
.hex-shine {
  background: linear-gradient(115deg, transparent 30%, rgb(255 255 255 / 0.45) 50%, transparent 70%);
  transform: translateX(-120%);
  animation: hex-shine 3.6s ease-in-out infinite;
  animation-delay: var(--d, 0ms);
}

@keyframes hex-shine {
  0%, 55% {
    transform: translateX(-120%);
  }
  75%, 100% {
    transform: translateX(120%);
  }
}

@media (prefers-reduced-motion: reduce) {
  .hex-shine {
    display: none;
  }
}
</style>
