<script setup lang="ts">
// The animated mark for one plan tier — the visual shorthand that has to read the
// same everywhere a tier is named: on a gated section in the theme editor, on a
// locked swatch, on the plans cards, on the current-plan chip.
//
// Inline SVG rather than an icon font because each mark ANIMATES as itself: Free
// orbits, Supporter beats, Sponsor catches the light, Partner interlocks. At 14px
// that motion is what distinguishes them at a glance — the silhouettes alone are
// too small to tell apart.
//
// Gradient ids are per-instance (useId) — several marks share a page, and a
// duplicate id would make every later one paint with the first one's fill.
import { TIER_LOOKS, type PlanTierKey } from '~/themes/tiers'

const props = withDefaults(defineProps<{
  tier: PlanTierKey
  /** Edge length in px. The marks are drawn on a 24×24 grid and scale cleanly. */
  size?: number
  /** Off for dense lists, where a dozen looping marks is noise rather than life. */
  animated?: boolean
  /** Paint from the tier's own hue instead of inheriting currentColor. */
  tinted?: boolean
}>(), { size: 16, animated: true, tinted: true })

const uid = useId()
const gradId = computed(() => `tier-grad-${uid}`)
const accent = computed(() => (props.tinted ? TIER_LOOKS[props.tier].accent : 'currentColor'))
</script>

<template>
  <svg
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    class="tier-mark shrink-0"
    :class="[`tier-mark--${tier}`, animated ? 'tier-mark--live' : '']"
    :style="{ '--tier-accent': accent }"
    aria-hidden="true"
    focusable="false"
  >
    <defs>
      <linearGradient :id="gradId" x1="0" y1="0" x2="24" y2="24" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stop-color="var(--tier-accent)" stop-opacity="1" />
        <stop offset="100%" stop-color="var(--tier-accent)" stop-opacity="0.45" />
      </linearGradient>
    </defs>

    <!-- Free — a launch ring with a satellite running it. -->
    <g v-if="tier === 'free'">
      <circle cx="12" cy="12" r="7.5" stroke="var(--tier-accent)" stroke-width="1.6" stroke-opacity="0.45" />
      <circle cx="12" cy="12" r="3.2" :fill="`url(#${gradId})`" />
      <g class="tm-orbit">
        <circle cx="12" cy="4.5" r="1.9" fill="var(--tier-accent)" />
      </g>
    </g>

    <!-- Supporter — a heart that beats, with the pulse it sends out. -->
    <g v-else-if="tier === 'supporter'">
      <circle class="tm-beat-ring" cx="12" cy="12" r="9" stroke="var(--tier-accent)" stroke-width="1.4" />
      <path
        class="tm-beat"
        d="M12 20.2s-7.4-4.6-7.4-9.5A4.3 4.3 0 0 1 12 8.1a4.3 4.3 0 0 1 7.4 2.6c0 4.9-7.4 9.5-7.4 9.5Z"
        :fill="`url(#${gradId})`"
        stroke="var(--tier-accent)"
        stroke-width="1.1"
        stroke-linejoin="round"
      />
    </g>

    <!-- Sponsor — a cut gem with a shine sweeping across its facets. -->
    <g v-else-if="tier === 'sponsor'">
      <clipPath :id="`${gradId}-gem`">
        <path d="M6.2 3.6h11.6l3.6 5.2L12 21 2.6 8.8 6.2 3.6Z" />
      </clipPath>
      <path
        d="M6.2 3.6h11.6l3.6 5.2L12 21 2.6 8.8 6.2 3.6Z"
        :fill="`url(#${gradId})`"
        stroke="var(--tier-accent)"
        stroke-width="1.2"
        stroke-linejoin="round"
      />
      <path d="M2.6 8.8h18.8M8.6 8.8 12 21M15.4 8.8 12 21M8.6 8.8l-2.4-5.2M15.4 8.8l2.4-5.2"
        stroke="var(--tier-accent)" stroke-width="0.85" stroke-opacity="0.55" />
      <g :clip-path="`url(#${gradId}-gem)`">
        <rect class="tm-shine" x="-14" y="0" width="8" height="24" fill="#fff" fill-opacity="0.55" transform="skewX(-18)" />
      </g>
    </g>

    <!-- Partner — two rings locked together, turning as one. -->
    <g v-else class="tm-lock">
      <circle cx="8.8" cy="12" r="5.6" stroke="var(--tier-accent)" stroke-width="1.7" />
      <circle cx="15.2" cy="12" r="5.6" stroke="var(--tier-accent)" stroke-width="1.7" stroke-opacity="0.6" />
      <circle cx="12" cy="12" r="1.5" fill="var(--tier-accent)" />
    </g>
  </svg>
</template>

<style scoped>
.tier-mark {
  overflow: visible;
}

/* Free — the satellite runs the ring. Rotation is around the 24×24 centre, so the
   dot only ever needs its resting position on the radius. */
.tm-orbit {
  transform-origin: 12px 12px;
}
.tier-mark--live .tm-orbit {
  animation: tm-spin 3.2s linear infinite;
}

/* Supporter — a two-stage beat (the double thump), with a ring going out on the
   downbeat. The ring rests invisible so a still mark is just the heart. */
.tm-beat {
  transform-origin: 12px 13px;
}
.tier-mark--live .tm-beat {
  animation: tm-beat 2.4s ease-in-out infinite;
}
.tm-beat-ring {
  transform-origin: 12px 12px;
  opacity: 0;
  fill: none;
}
.tier-mark--live .tm-beat-ring {
  animation: tm-beat-ring 2.4s ease-out infinite;
}

/* Sponsor — the shine crosses the gem, clipped to its silhouette. */
.tier-mark--live .tm-shine {
  animation: tm-shine 3.6s cubic-bezier(0.5, 0, 0.3, 1) infinite;
}
.tm-shine {
  transform: translateX(0);
}

/* Partner — the pair turns together, slowly. */
.tm-lock {
  transform-origin: 12px 12px;
}
.tier-mark--live .tm-lock {
  animation: tm-spin 14s linear infinite;
}

@keyframes tm-spin {
  to { transform: rotate(360deg); }
}
@keyframes tm-beat {
  0%, 58%, 100% { transform: scale(1); }
  12% { transform: scale(1.16); }
  24% { transform: scale(0.98); }
  36% { transform: scale(1.1); }
}
@keyframes tm-beat-ring {
  0% { transform: scale(0.5); opacity: 0.5; }
  45%, 100% { transform: scale(1.15); opacity: 0; }
}
@keyframes tm-shine {
  0%, 12% { transform: translateX(0); }
  55%, 100% { transform: translateX(46px); }
}

/* A mark that never moves still has to read as its tier — every resting state
   above is the full silhouette, so switching motion off loses nothing but motion. */
@media (prefers-reduced-motion: reduce) {
  .tier-mark--live .tm-orbit,
  .tier-mark--live .tm-beat,
  .tier-mark--live .tm-beat-ring,
  .tier-mark--live .tm-shine,
  .tier-mark--live .tm-lock {
    animation: none;
  }
}
</style>
