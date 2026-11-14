<script setup lang="ts">
// Illustrated empty states for the DAO: a ballot box, a crowd waiting for its first
// face, a coin stack, a chart about to start. Line drawings in the primary tone with
// one floating accent, so "nothing here yet" reads as an invitation, not an error.
// Decorative (aria-hidden): the text beside it carries the meaning.
defineProps<{ variant: 'ballot' | 'people' | 'holders' | 'history' | 'votes' }>()
</script>

<template>
  <svg class="dao-empty-art" viewBox="0 0 160 110" fill="none" aria-hidden="true">
    <!-- soft ground -->
    <ellipse cx="80" cy="100" rx="56" ry="6" class="dao-empty-art__ground" />

    <g v-if="variant === 'ballot'" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round">
      <g class="dao-empty-art__float">
        <rect x="64" y="10" width="34" height="42" rx="4" class="dao-empty-art__card" transform="rotate(-6 81 31)" />
        <path d="M72 26 l5 5 10 -11" transform="rotate(-6 81 31)" />
      </g>
      <path d="M40 58 h80 l-6 38 H46 Z" class="dao-empty-art__fill" />
      <path d="M58 58 h44" stroke-width="4" />
      <path d="M68 76 h24" stroke-opacity="0.5" />
    </g>

    <g v-else-if="variant === 'people'" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
      <circle cx="50" cy="56" r="11" class="dao-empty-art__fill" />
      <path d="M32 94 c0 -14 8 -22 18 -22 s18 8 18 22" class="dao-empty-art__fill" />
      <circle cx="110" cy="56" r="11" class="dao-empty-art__fill" />
      <path d="M92 94 c0 -14 8 -22 18 -22 s18 8 18 22" class="dao-empty-art__fill" />
      <circle cx="80" cy="46" r="14" stroke-dasharray="3 5" />
      <path d="M58 94 c0 -18 10 -28 22 -28 s22 10 22 28" stroke-dasharray="3 5" />
      <g class="dao-empty-art__float">
        <path d="M68 22 l4 -10 8 7 8 -7 4 10 z" class="dao-empty-art__card" stroke-linejoin="round" />
      </g>
    </g>

    <g v-else-if="variant === 'holders'" stroke="currentColor" stroke-width="2.2">
      <ellipse cx="80" cy="86" rx="30" ry="9" class="dao-empty-art__fill" />
      <path d="M50 86 v-12 M110 86 v-12" />
      <ellipse cx="80" cy="74" rx="30" ry="9" class="dao-empty-art__fill" />
      <path d="M50 74 v-12 M110 74 v-12" stroke-dasharray="3 4" />
      <ellipse cx="80" cy="62" rx="30" ry="9" stroke-dasharray="3 4" />
      <g class="dao-empty-art__float">
        <circle cx="80" cy="24" r="14" class="dao-empty-art__card" />
        <path d="M74 30 V18 l12 12 V18" stroke-linecap="round" stroke-linejoin="round" />
      </g>
    </g>

    <g v-else-if="variant === 'history'" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M30 92 H130" stroke-opacity="0.5" />
      <path d="M30 92 V 20" stroke-opacity="0.5" />
      <path d="M36 84 L 62 76 L 84 80 L 106 58" class="dao-empty-art__line" />
      <path d="M106 58 L 124 40" stroke-dasharray="3 5" />
      <g class="dao-empty-art__float">
        <path d="M124 40 V 14 l14 5 -14 5" class="dao-empty-art__card" />
      </g>
    </g>

    <g v-else stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
      <rect x="42" y="34" width="76" height="56" rx="8" class="dao-empty-art__fill" />
      <path d="M54 54 h30 M54 66 h46 M54 78 h22" stroke-opacity="0.55" />
      <g class="dao-empty-art__float">
        <circle cx="114" cy="30" r="13" class="dao-empty-art__card" />
        <path d="M108 30 l4 4 8 -8" />
      </g>
    </g>
  </svg>
</template>

<style scoped>
.dao-empty-art {
  width: 132px;
  height: auto;
  color: color-mix(in oklch, var(--ui-primary) 70%, var(--ui-text-muted));
}

.dao-empty-art__ground {
  fill: color-mix(in oklch, var(--ui-primary) 10%, transparent);
}

.dao-empty-art__fill {
  fill: color-mix(in oklch, var(--ui-primary) 8%, var(--ui-bg));
}

.dao-empty-art__card {
  fill: color-mix(in oklch, var(--ui-primary) 18%, var(--ui-bg));
}

.dao-empty-art__line {
  stroke: var(--ui-primary);
}

.dao-empty-art__float {
  animation: dao-empty-float 3.6s ease-in-out infinite;
  animation-play-state: paused;
  transform-box: fill-box;
  transform-origin: center;
}

/* Only while the DAO tab is on screen (DaoTab sets .dao-visible). */
:global(.dao-visible) .dao-empty-art__float {
  animation-play-state: running;
}

@keyframes dao-empty-float {
  50% { transform: translateY(-4px) rotate(-2deg); }
}

@media (prefers-reduced-motion: reduce) {
  .dao-empty-art__float { animation: none; }
}
</style>
