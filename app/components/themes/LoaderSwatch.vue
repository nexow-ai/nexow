<script setup lang="ts">
// A pick-me tile for one boot-splash loader, running a miniature of the real
// animation so the choice is made by watching it rather than by reading a word.
// The splash itself is inline HTML/CSS in spa-loading-template.html (it must
// paint before any bundle parses), so these previews are a deliberate re-creation
// — keep the two in step when either changes.
import type { SplashLoaderKey } from '~/composables/settings/useAppearance'
import type { AppearanceTier } from '~/billing/entitlements'

defineProps<{
  loader: SplashLoaderKey
  label: string
  selected: boolean
  locked: boolean
  /** Progress fill color — the theme's resolved splash fill. */
  fill: string
  /** Which plan this loader belongs to — drives the lock's colour and mark. */
  tier: AppearanceTier
}>()

defineEmits<{ select: [] }>()
</script>

<template>
  <button
    type="button"
    class="group relative flex flex-col items-center gap-1 focus:outline-none"
    :aria-pressed="selected"
    :aria-label="label"
    @click="$emit('select')"
  >
    <span
      class="relative grid h-11 w-full place-items-center overflow-hidden rounded-md border bg-elevated transition"
      :class="[
        selected ? 'border-primary ring-1 ring-primary' : 'border-default group-hover:border-accented',
        locked ? 'opacity-60' : ''
      ]"
      :style="{ '--swatch-fill': fill }"
    >
      <!-- Ring-based: circular track + sweeping arc. -->
      <span v-if="loader === 'rounded'" class="lp-ring">
        <span class="lp-ring__arc" />
      </span>

      <!-- Pulse: a solid core with a ring breathing out of it. -->
      <span v-else-if="loader === 'pulse'" class="lp-pulse">
        <span class="lp-pulse__wave" />
        <span class="lp-pulse__core" />
      </span>

      <!-- Ripple: three rings going out in sequence, no core. -->
      <span v-else-if="loader === 'ripple'" class="lp-pulse">
        <span class="lp-pulse__wave lp-pulse__wave--1" />
        <span class="lp-pulse__wave lp-pulse__wave--2" />
        <span class="lp-pulse__wave lp-pulse__wave--3" />
      </span>

      <!-- Orbit / Comet: a static track with a dot running it; the comet trails. -->
      <span v-else-if="loader === 'orbit' || loader === 'comet'" class="lp-ring lp-ring--track">
        <span class="lp-orbit">
          <span v-if="loader === 'comet'" class="lp-orbit__tail" />
          <span class="lp-orbit__dot" />
        </span>
      </span>

      <!-- Bars: three columns bouncing out of phase. -->
      <span v-else-if="loader === 'bars'" class="lp-bars">
        <span class="lp-bars__bar" />
        <span class="lp-bars__bar" />
        <span class="lp-bars__bar" />
      </span>

      <!-- Bar-based. -->
      <span v-else class="lp-bar">
        <span class="lp-bar__fill" :class="loader === 'shimmer' ? 'lp-bar__fill--shimmer' : ''" />
      </span>

      <ThemesPremiumBadge v-if="locked" variant="corner" :tier="tier" />
    </span>
    <span
      class="text-[10px] leading-none transition"
      :class="selected ? 'text-primary' : 'text-dimmed group-hover:text-muted'"
    >{{ label }}</span>
  </button>
</template>

<style scoped>
/* Ring ------------------------------------------------------------------- */
.lp-ring {
  position: relative;
  display: block;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  border: 2px solid color-mix(in oklch, var(--ui-text-dimmed) 35%, transparent);
}
.lp-ring__arc {
  position: absolute;
  inset: -2px;
  border-radius: 50%;
  border: 2px solid transparent;
  border-top-color: var(--swatch-fill);
  border-right-color: var(--swatch-fill);
  animation: lp-spin 1.6s cubic-bezier(0.5, 0, 0.5, 1) infinite;
}

/* Pulse ------------------------------------------------------------------ */
.lp-pulse {
  position: relative;
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
}
.lp-pulse__core {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--swatch-fill);
}
.lp-pulse__wave {
  position: absolute;
  inset: 0;
  border-radius: 50%;
  border: 2px solid var(--swatch-fill);
  animation: lp-pulse 2s cubic-bezier(0.22, 0.61, 0.36, 1) infinite;
}

/* Ripple: the same wave element as Pulse, three of them a third of a cycle apart. */
.lp-pulse__wave--1 { animation-delay: 0s; }
.lp-pulse__wave--2 { animation-delay: 0.66s; }
.lp-pulse__wave--3 { animation-delay: 1.32s; }

/* Orbit ------------------------------------------------------------------ */
.lp-orbit {
  position: absolute;
  inset: -2px;
  animation: lp-spin 1.4s linear infinite;
}
/* Comet's trail: a quarter-turn arc fading out behind the head, drawn as a
   conic gradient masked to the ring's stroke. */
.lp-orbit__tail {
  position: absolute;
  inset: 0;
  border-radius: 50%;
  background: conic-gradient(
    from 0deg,
    var(--swatch-fill) 0deg,
    color-mix(in oklch, var(--swatch-fill) 22%, transparent) 55deg,
    transparent 90deg
  );
  transform: rotate(-90deg);
  -webkit-mask: radial-gradient(circle, transparent 8px, #000 8px, #000 11px, transparent 11px);
  mask: radial-gradient(circle, transparent 8px, #000 8px, #000 11px, transparent 11px);
}

/* Bars ------------------------------------------------------------------- */
.lp-bars {
  display: flex;
  align-items: flex-end;
  gap: 3px;
  height: 20px;
}
.lp-bars__bar {
  display: block;
  width: 4px;
  height: 100%;
  border-radius: 2px;
  background: var(--swatch-fill);
  transform-origin: bottom center;
  animation: lp-bars 1.1s ease-in-out infinite;
}
.lp-bars__bar:nth-child(2) { animation-delay: 0.16s; }
.lp-bars__bar:nth-child(3) { animation-delay: 0.32s; }
.lp-orbit__dot {
  position: absolute;
  left: 50%;
  top: 50%;
  width: 5px;
  height: 5px;
  margin: -2.5px 0 0 -2.5px;
  border-radius: 50%;
  background: var(--swatch-fill);
  box-shadow: 0 0 6px var(--swatch-fill);
  transform: translateY(-11px);
}

/* Bar -------------------------------------------------------------------- */
.lp-bar {
  position: relative;
  display: block;
  width: 46px;
  height: 4px;
  border-radius: 999px;
  overflow: hidden;
  background: color-mix(in oklch, var(--ui-text-dimmed) 30%, transparent);
}
.lp-bar__fill {
  position: absolute;
  inset: 0;
  border-radius: 999px;
  background: var(--swatch-fill);
  transform-origin: left center;
  animation: lp-fill 2.4s ease-in-out infinite;
}
.lp-bar__fill--shimmer::after {
  content: "";
  position: absolute;
  inset: 0;
  background: linear-gradient(100deg, transparent 20%, var(--ui-bg) 50%, transparent 80%);
  opacity: 0.6;
  animation: lp-sheen 1.5s ease-in-out infinite;
}

@keyframes lp-spin {
  to { transform: rotate(360deg); }
}
@keyframes lp-pulse {
  0% { transform: scale(0.45); opacity: 0; }
  20% { opacity: 0.55; }
  100% { transform: scale(1); opacity: 0; }
}
@keyframes lp-fill {
  0%, 100% { transform: scaleX(0.08); }
  60% { transform: scaleX(0.92); }
}
@keyframes lp-sheen {
  from { transform: translateX(-100%); }
  to { transform: translateX(100%); }
}
@keyframes lp-bars {
  0%, 100% { transform: scaleY(0.3); }
  50% { transform: scaleY(1); }
}

/* Honour the motion preference: the tiles freeze at a readable resting state. */
@media (prefers-reduced-motion: reduce) {
  .lp-ring__arc,
  .lp-orbit,
  .lp-bar__fill,
  .lp-bars__bar,
  .lp-bar__fill--shimmer::after {
    animation: none;
  }
  .lp-pulse__wave { animation: none; opacity: 0.5; }
  .lp-bar__fill { transform: scaleX(0.66); }
  .lp-bars__bar:nth-child(2) { height: 60%; }
  .lp-bars__bar:nth-child(3) { height: 80%; }
}
</style>
