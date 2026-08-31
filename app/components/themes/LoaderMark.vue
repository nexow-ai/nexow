<script setup lang="ts">
// The animation of ONE boot-splash loader style, on its own so the picker tile and
// the in-app loading states (a widget booting its sandbox, a deferred tile) all
// render the same thing the splash does.
//
// The splash itself is inline HTML/CSS in spa-loading-template.html (it must paint
// before any bundle parses), so this is a deliberate re-creation — keep the two in
// step when either changes.
import { computed } from 'vue'
import type { SplashLoaderKey } from '~/composables/settings/useAppearance'

const props = withDefaults(defineProps<{
  loader: SplashLoaderKey
  /** Ink color — the theme's resolved splash fill. */
  fill: string
  /** Diameter of the round styles, in px. Every other measure is derived from it,
   *  so one number scales the whole mark. */
  size?: number
}>(), { size: 22 })

const style = computed(() => ({
  '--loader-fill': props.fill,
  '--loader-size': `${props.size}px`
}))
</script>

<template>
  <span class="lm" :style="style">
    <!-- Ring-based: circular track + sweeping arc. -->
    <span v-if="loader === 'rounded'" class="lm-ring">
      <span class="lm-ring__arc" />
    </span>

    <!-- Pulse: a solid core with a ring breathing out of it. -->
    <span v-else-if="loader === 'pulse'" class="lm-pulse">
      <span class="lm-pulse__wave" />
      <span class="lm-pulse__core" />
    </span>

    <!-- Ripple: three rings going out in sequence, no core. -->
    <span v-else-if="loader === 'ripple'" class="lm-pulse">
      <span class="lm-pulse__wave lm-pulse__wave--1" />
      <span class="lm-pulse__wave lm-pulse__wave--2" />
      <span class="lm-pulse__wave lm-pulse__wave--3" />
    </span>

    <!-- Orbit / Comet: a static track with a dot running it; the comet trails. -->
    <span v-else-if="loader === 'orbit' || loader === 'comet'" class="lm-ring lm-ring--track">
      <span class="lm-orbit">
        <span v-if="loader === 'comet'" class="lm-orbit__tail" />
        <span class="lm-orbit__dot" />
      </span>
    </span>

    <!-- Bars: three columns bouncing out of phase. -->
    <span v-else-if="loader === 'bars'" class="lm-bars">
      <span class="lm-bars__bar" />
      <span class="lm-bars__bar" />
      <span class="lm-bars__bar" />
    </span>

    <!-- Bar-based. -->
    <span v-else class="lm-bar">
      <span class="lm-bar__fill" :class="loader === 'shimmer' ? 'lm-bar__fill--shimmer' : ''" />
    </span>
  </span>
</template>

<style scoped>
.lm {
  /* Stroke weight and the ring's inner radius, both proportional to the size so a
     26px widget loader and a 22px swatch are the same drawing. */
  --loader-stroke: calc(var(--loader-size) / 11);
  --loader-hole: calc(var(--loader-size) * 0.364);
  display: inline-grid;
  place-items: center;
  line-height: 0;
}

/* Ring ------------------------------------------------------------------- */
.lm-ring {
  position: relative;
  display: block;
  width: var(--loader-size);
  height: var(--loader-size);
  border-radius: 50%;
  border: var(--loader-stroke) solid color-mix(in oklch, var(--ui-text-dimmed) 35%, transparent);
}
.lm-ring__arc {
  position: absolute;
  inset: calc(var(--loader-stroke) * -1);
  border-radius: 50%;
  border: var(--loader-stroke) solid transparent;
  border-top-color: var(--loader-fill);
  border-right-color: var(--loader-fill);
  animation: lm-spin 1.6s cubic-bezier(0.5, 0, 0.5, 1) infinite;
}

/* Pulse ------------------------------------------------------------------ */
.lm-pulse {
  position: relative;
  display: grid;
  place-items: center;
  width: var(--loader-size);
  height: var(--loader-size);
}
.lm-pulse__core {
  width: calc(var(--loader-size) * 0.41);
  height: calc(var(--loader-size) * 0.41);
  border-radius: 50%;
  background: var(--loader-fill);
}
.lm-pulse__wave {
  position: absolute;
  inset: 0;
  border-radius: 50%;
  border: var(--loader-stroke) solid var(--loader-fill);
  animation: lm-pulse 2s cubic-bezier(0.22, 0.61, 0.36, 1) infinite;
}

/* Ripple: the same wave element as Pulse, three of them a third of a cycle apart. */
.lm-pulse__wave--1 { animation-delay: 0s; }
.lm-pulse__wave--2 { animation-delay: 0.66s; }
.lm-pulse__wave--3 { animation-delay: 1.32s; }

/* Orbit ------------------------------------------------------------------ */
.lm-orbit {
  position: absolute;
  inset: calc(var(--loader-stroke) * -1);
  animation: lm-spin 1.4s linear infinite;
}
/* Comet's trail: a quarter-turn arc fading out behind the head, drawn as a
   conic gradient masked to the ring's stroke. */
.lm-orbit__tail {
  position: absolute;
  inset: 0;
  border-radius: 50%;
  background: conic-gradient(
    from 0deg,
    var(--loader-fill) 0deg,
    color-mix(in oklch, var(--loader-fill) 22%, transparent) 55deg,
    transparent 90deg
  );
  transform: rotate(-90deg);
  -webkit-mask: radial-gradient(circle, transparent var(--loader-hole), #000 var(--loader-hole), #000 calc(var(--loader-size) * 0.5), transparent calc(var(--loader-size) * 0.5));
  mask: radial-gradient(circle, transparent var(--loader-hole), #000 var(--loader-hole), #000 calc(var(--loader-size) * 0.5), transparent calc(var(--loader-size) * 0.5));
}
.lm-orbit__dot {
  position: absolute;
  left: 50%;
  top: 50%;
  width: calc(var(--loader-size) * 0.227);
  height: calc(var(--loader-size) * 0.227);
  margin: calc(var(--loader-size) * -0.114) 0 0 calc(var(--loader-size) * -0.114);
  border-radius: 50%;
  background: var(--loader-fill);
  box-shadow: 0 0 calc(var(--loader-size) * 0.27) var(--loader-fill);
  transform: translateY(calc(var(--loader-size) * -0.5));
}

/* Bars ------------------------------------------------------------------- */
.lm-bars {
  display: flex;
  align-items: flex-end;
  gap: calc(var(--loader-size) * 0.136);
  height: calc(var(--loader-size) * 0.91);
}
.lm-bars__bar {
  display: block;
  width: calc(var(--loader-size) * 0.18);
  height: 100%;
  border-radius: 999px;
  background: var(--loader-fill);
  transform-origin: bottom center;
  animation: lm-bars 1.1s ease-in-out infinite;
}
.lm-bars__bar:nth-child(2) { animation-delay: 0.16s; }
.lm-bars__bar:nth-child(3) { animation-delay: 0.32s; }

/* Bar -------------------------------------------------------------------- */
.lm-bar {
  position: relative;
  display: block;
  width: calc(var(--loader-size) * 2.09);
  height: calc(var(--loader-size) * 0.18);
  border-radius: 999px;
  overflow: hidden;
  background: color-mix(in oklch, var(--ui-text-dimmed) 30%, transparent);
}
.lm-bar__fill {
  position: absolute;
  inset: 0;
  border-radius: 999px;
  background: var(--loader-fill);
  transform-origin: left center;
  animation: lm-fill 2.4s ease-in-out infinite;
}
.lm-bar__fill--shimmer::after {
  content: "";
  position: absolute;
  inset: 0;
  background: linear-gradient(100deg, transparent 20%, var(--ui-bg) 50%, transparent 80%);
  opacity: 0.6;
  animation: lm-sheen 1.5s ease-in-out infinite;
}

@keyframes lm-spin {
  to { transform: rotate(360deg); }
}
@keyframes lm-pulse {
  0% { transform: scale(0.45); opacity: 0; }
  20% { opacity: 0.55; }
  100% { transform: scale(1); opacity: 0; }
}
@keyframes lm-fill {
  0%, 100% { transform: scaleX(0.08); }
  60% { transform: scaleX(0.92); }
}
@keyframes lm-sheen {
  from { transform: translateX(-100%); }
  to { transform: translateX(100%); }
}
@keyframes lm-bars {
  0%, 100% { transform: scaleY(0.3); }
  50% { transform: scaleY(1); }
}

/* Honour the motion preference: the mark freezes at a readable resting state. */
@media (prefers-reduced-motion: reduce) {
  .lm-ring__arc,
  .lm-orbit,
  .lm-bar__fill,
  .lm-bars__bar,
  .lm-bar__fill--shimmer::after {
    animation: none;
  }
  .lm-pulse__wave { animation: none; opacity: 0.5; }
  .lm-bar__fill { transform: scaleX(0.66); }
  .lm-bars__bar:nth-child(2) { height: 60%; }
  .lm-bars__bar:nth-child(3) { height: 80%; }
}
</style>
