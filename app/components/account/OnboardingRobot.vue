<script setup lang="ts">
// NEXO — the onboarding guide. A tin-toy robot with a CRT face plate, drawn as
// one inline SVG so it can be themed by the accent the user just picked and
// animated entirely in CSS (no sprite sheet, no animation library).
//
// It is a puppet: the parent sets `state` and the robot performs. Every state
// composes onto the same idle bob, so transitions never snap.
//   idle      — bob, slow blink
//   thinking  — antenna pulses, eyes glance up, one hand to the chin
//   talking   — mouth waveform + chest LEDs run, arms gesture
//   happy     — smile, a little hop, every LED lit
//   pointing  — leans and extends an arm toward `dir` (used on tour stops)
//
// prefers-reduced-motion drops the motion but keeps the expression (mouth, eyes
// and LEDs are state, not movement), so the robot still reads as talking.

const props = withDefaults(defineProps<{
  state?: 'idle' | 'thinking' | 'talking' | 'happy' | 'pointing'
  /** Which way to lean and point when state is 'pointing'. */
  dir?: 'left' | 'right'
  /** Hex accent — defaults to the live theme primary. */
  accent?: string | null
  /** Rendered width in px; the SVG scales with it. */
  size?: number
}>(), {
  state: 'idle',
  dir: 'right',
  accent: null,
  size: 132
})

const rootClass = computed(() => [
  `is-${props.state}`,
  props.state === 'pointing' ? `dir-${props.dir}` : ''
])

const isHappy = computed(() => props.state === 'happy')

// Five mouth bars; the index drives the stagger so the waveform reads as speech
// rather than a metronome. Four chest LEDs run the same trick.
const MOUTH_BARS = [0, 1, 2, 3, 4]
const CHEST_LEDS = [0, 1, 2, 3]
</script>

<template>
  <svg
    class="nexo"
    :class="rootClass"
    :style="{
      width: `${size}px`,
      '--bot-a': accent || 'var(--ui-primary)'
    }"
    viewBox="0 0 120 152"
    fill="none"
    role="img"
    :aria-label="$t('account.onboarding.robotAlt')"
  >
    <defs>
      <linearGradient id="nexo-shell" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="var(--bot-shell-hi)" />
        <stop offset="100%" stop-color="var(--bot-shell)" />
      </linearGradient>
      <linearGradient id="nexo-glass" x1="0" y1="0" x2="0.4" y2="1">
        <stop offset="0%" stop-color="var(--bot-glass-hi)" />
        <stop offset="100%" stop-color="var(--bot-glass)" />
      </linearGradient>
      <radialGradient id="nexo-glow">
        <stop offset="0%" stop-color="var(--bot-a)" stop-opacity="0.4" />
        <stop offset="100%" stop-color="var(--bot-a)" stop-opacity="0" />
      </radialGradient>
      <!-- CRT scanlines: one 3-unit tile repeated across the face plate. -->
      <pattern id="nexo-scanlines" width="3" height="3" patternUnits="userSpaceOnUse">
        <rect width="3" height="1.2" fill="rgb(0 0 0 / 26%)" />
      </pattern>
      <!-- The face plate clips the scanlines + sweep so they never spill onto the shell. -->
      <clipPath id="nexo-face-clip">
        <rect x="32" y="32" width="56" height="36" rx="8" />
      </clipPath>
    </defs>

    <!-- Accent halo, behind everything. -->
    <ellipse class="halo" cx="60" cy="80" rx="58" ry="66" fill="url(#nexo-glow)" />

    <g class="bob">
      <g class="hop">
        <g class="lean">
          <!-- ── antenna ─────────────────────────────────────────────── -->
          <line class="antenna-wire" x1="60" y1="24" x2="60" y2="13" />
          <circle class="bulb" cx="60" cy="9" r="4.5" />

          <!-- ── head ────────────────────────────────────────────────── -->
          <rect class="shell" x="24" y="22" width="72" height="52" rx="15" />
          <!-- side knobs (ears) -->
          <rect class="knob" x="18" y="38" width="6" height="16" rx="3" />
          <rect class="knob" x="96" y="38" width="6" height="16" rx="3" />

          <!-- face plate -->
          <rect class="bezel" x="29" y="28" width="62" height="44" rx="11" />
          <rect class="glass" x="32" y="32" width="56" height="36" rx="8" />

          <g clip-path="url(#nexo-face-clip)">
            <!-- a sweep that travels down the tube; scanlines are drawn last so
                 they sit over the eyes and mouth like a real phosphor grille -->
            <rect class="sweep" x="32" y="26" width="56" height="7" />

            <!-- eyes -->
            <g class="eye eye-l">
              <rect class="eye-well" x="41" y="39" width="15" height="13" rx="5" />
              <rect class="pupil" x="45.5" y="42.5" width="6" height="6" rx="2.4" />
            </g>
            <g class="eye eye-r">
              <rect class="eye-well" x="64" y="39" width="15" height="13" rx="5" />
              <rect class="pupil" x="68.5" y="42.5" width="6" height="6" rx="2.4" />
            </g>

            <!-- mouth: a waveform while talking, a smile when happy -->
            <g v-if="!isHappy" class="mouth">
              <rect
                v-for="i in MOUTH_BARS"
                :key="i"
                class="mouth-bar"
                :style="{ '--i': i }"
                :x="49.5 + i * 4.5"
                y="55"
                width="3"
                height="9"
                rx="1.5"
              />
            </g>
            <path v-else class="smile" d="M50 55 Q60 65 70 55" />

            <rect class="scanlines" x="32" y="32" width="56" height="36" />
          </g>

          <!-- ── neck ────────────────────────────────────────────────── -->
          <rect class="neck" x="52" y="73" width="16" height="8" rx="3" />

          <!-- ── arms (rotate about the shoulders) ───────────────────── -->
          <g class="arm arm-l">
            <rect class="shell" x="17" y="86" width="10" height="30" rx="5" />
            <circle class="hand" cx="22" cy="119" r="5.5" />
          </g>
          <g class="arm arm-r">
            <rect class="shell" x="93" y="86" width="10" height="30" rx="5" />
            <circle class="hand" cx="98" cy="119" r="5.5" />
          </g>

          <!-- ── body ────────────────────────────────────────────────── -->
          <rect class="shell" x="27" y="80" width="66" height="50" rx="13" />
          <rect class="chest" x="36" y="88" width="48" height="17" rx="5" />
          <rect
            v-for="i in CHEST_LEDS"
            :key="i"
            class="led"
            :style="{ '--i': i }"
            :x="41.5 + i * 9.5"
            y="92"
            width="5"
            height="9"
            rx="2.2"
          />
          <!-- dial -->
          <circle class="dial" cx="60" cy="117" r="7.5" />
          <line class="needle" x1="60" y1="117" x2="60" y2="111.5" />

          <!-- ── legs + feet ─────────────────────────────────────────── -->
          <rect class="leg" x="40" y="129" width="13" height="9" rx="3" />
          <rect class="leg" x="67" y="129" width="13" height="9" rx="3" />
          <rect class="foot" x="34" y="136" width="23" height="8" rx="4" />
          <rect class="foot" x="63" y="136" width="23" height="8" rx="4" />
        </g>
      </g>
    </g>
  </svg>
</template>

<style scoped>
/* The shell palette is derived from the live theme tokens so the robot sits in
   both light and dark without a second set of colors. */
.nexo {
  --bot-shell: color-mix(in oklch, var(--ui-text) 16%, var(--ui-bg-elevated));
  --bot-shell-hi: color-mix(in oklch, var(--ui-text) 6%, var(--ui-bg-elevated));
  --bot-edge: color-mix(in oklch, var(--ui-text) 30%, transparent);
  --bot-glass: color-mix(in oklch, var(--ui-bg) 40%, #05070d);
  --bot-glass-hi: color-mix(in oklch, var(--bot-a) 12%, #0a1018);

  height: auto;
  overflow: visible;
}

.shell {
  fill: url(#nexo-shell);
  stroke: var(--bot-edge);
  stroke-width: 1.2;
}

.knob,
.neck,
.leg {
  fill: var(--bot-shell);
  stroke: var(--bot-edge);
  stroke-width: 1;
}

.foot {
  fill: color-mix(in oklch, var(--ui-text) 34%, var(--ui-bg-elevated));
}

.hand {
  fill: var(--bot-shell);
  stroke: var(--bot-edge);
  stroke-width: 1.2;
}

.bezel {
  fill: color-mix(in oklch, var(--ui-text) 30%, var(--ui-bg-elevated));
}

.glass {
  fill: url(#nexo-glass);
}

.scanlines {
  fill: url(#nexo-scanlines);
  opacity: 0.45;
  pointer-events: none;
}

/* Phosphor sweep travelling down the tube. */
.sweep {
  fill: var(--bot-a);
  opacity: 0.12;
  animation: nexo-sweep 4.2s linear infinite;
}

/* ── face ─────────────────────────────────────────────────────────────── */
.eye-well {
  fill: color-mix(in oklch, var(--bot-a) 22%, #060a10);
  stroke: color-mix(in oklch, var(--bot-a) 45%, transparent);
  stroke-width: 1;
}

.pupil {
  fill: var(--bot-a);
  filter: drop-shadow(0 0 3px var(--bot-a));
  transition: transform 0.35s cubic-bezier(0.2, 0.7, 0.2, 1);
  transform-box: view-box;
}

.eye {
  transform-box: view-box;
  transform-origin: center;
  animation: nexo-blink 5.4s ease-in-out infinite;
}
.eye-r { animation-delay: 0.06s; }

/* Eyes glance up while the robot thinks. */
.is-thinking .pupil { transform: translate(-1.5px, -2.5px); }
.is-pointing.dir-right .pupil { transform: translateX(2px); }
.is-pointing.dir-left .pupil { transform: translateX(-2px); }

.mouth-bar {
  fill: var(--bot-a);
  opacity: 0.85;
  transform-box: view-box;
  transform-origin: center;
  transform: scaleY(0.34);
  transition: transform 0.2s ease;
}

.is-talking .mouth-bar {
  animation: nexo-wave 0.62s ease-in-out infinite;
  animation-delay: calc(var(--i) * 0.08s);
}

.smile {
  fill: none;
  stroke: var(--bot-a);
  stroke-width: 3;
  stroke-linecap: round;
  filter: drop-shadow(0 0 4px var(--bot-a));
}

/* ── antenna ──────────────────────────────────────────────────────────── */
.antenna-wire {
  stroke: var(--bot-edge);
  stroke-width: 2.4;
  stroke-linecap: round;
}

.bulb {
  fill: var(--bot-a);
  opacity: 0.55;
  transform-box: view-box;
  transform-origin: center;
  transition: opacity 0.3s ease;
}

.is-thinking .bulb,
.is-talking .bulb {
  animation: nexo-bulb 1.1s ease-in-out infinite;
}
.is-happy .bulb {
  opacity: 1;
  filter: drop-shadow(0 0 7px var(--bot-a));
}

/* ── chest ────────────────────────────────────────────────────────────── */
.chest {
  fill: color-mix(in oklch, var(--ui-text) 26%, var(--ui-bg-elevated));
}

.led {
  fill: var(--bot-a);
  opacity: 0.22;
  transition: opacity 0.25s ease;
}

/* LEDs run left→right while it speaks — the "typing" tell. */
.is-talking .led {
  animation: nexo-led 0.9s ease-in-out infinite;
  animation-delay: calc(var(--i) * 0.11s);
}
.is-happy .led {
  opacity: 1;
  filter: drop-shadow(0 0 5px var(--bot-a));
}

.dial {
  fill: color-mix(in oklch, var(--ui-text) 26%, var(--ui-bg-elevated));
  stroke: var(--bot-edge);
  stroke-width: 1;
}

.needle {
  stroke: var(--bot-a);
  stroke-width: 2;
  stroke-linecap: round;
  transform-box: view-box;
  transform-origin: 60px 117px;
  transition: transform 0.5s cubic-bezier(0.2, 0.7, 0.2, 1);
}
.is-talking .needle { transform: rotate(38deg); }
.is-thinking .needle { transform: rotate(-42deg); }
.is-happy .needle { transform: rotate(120deg); }

/* ── arms ─────────────────────────────────────────────────────────────── */
.arm {
  transform-box: view-box;
  transition: transform 0.45s cubic-bezier(0.3, 1.2, 0.4, 1);
}
.arm-l { transform-origin: 22px 90px; }
.arm-r { transform-origin: 98px 90px; }

/* Gentle gesturing while speaking. */
.is-talking .arm-l { animation: nexo-gesture-l 2.4s ease-in-out infinite; }
.is-talking .arm-r { animation: nexo-gesture-r 2.4s ease-in-out infinite; }

/* Hand to the chin. */
.is-thinking .arm-r { transform: rotate(-112deg); }

/* Both arms up. */
.is-happy .arm-l { transform: rotate(38deg); }
.is-happy .arm-r { transform: rotate(-38deg); }

/* Point at whatever the spotlight is on. */
.is-pointing.dir-right .arm-r { transform: rotate(-72deg); }
.is-pointing.dir-left .arm-l { transform: rotate(72deg); }

/* ── whole-body motion ────────────────────────────────────────────────── */
.bob {
  transform-box: view-box;
  animation: nexo-bob 3.6s ease-in-out infinite;
}

.hop {
  transform-box: view-box;
  transform-origin: 60px 144px;
}
.is-happy .hop { animation: nexo-hop 0.62s cubic-bezier(0.3, 1.4, 0.5, 1) 2; }

.lean {
  transform-box: view-box;
  transform-origin: 60px 140px;
  transition: transform 0.45s cubic-bezier(0.3, 1.2, 0.4, 1);
}
.is-pointing.dir-right .lean { transform: rotate(5deg); }
.is-pointing.dir-left .lean { transform: rotate(-5deg); }

.halo {
  opacity: 0.5;
  transform-box: view-box;
  transform-origin: center;
  animation: nexo-halo 5s ease-in-out infinite;
}
.is-happy .halo { opacity: 0.9; }

/* ── keyframes ────────────────────────────────────────────────────────── */
@keyframes nexo-bob {
  0%, 100% { transform: translateY(0); }
  50% { transform: translateY(-3.5px); }
}

@keyframes nexo-hop {
  0% { transform: translateY(0) scaleY(1); }
  30% { transform: translateY(-9px) scaleY(1.04); }
  60% { transform: translateY(0) scaleY(0.94); }
  100% { transform: translateY(0) scaleY(1); }
}

@keyframes nexo-blink {
  0%, 92%, 100% { transform: scaleY(1); }
  95%, 97% { transform: scaleY(0.12); }
}

@keyframes nexo-wave {
  0%, 100% { transform: scaleY(0.3); }
  50% { transform: scaleY(1); }
}

@keyframes nexo-led {
  0%, 100% { opacity: 0.22; }
  50% { opacity: 1; }
}

@keyframes nexo-bulb {
  0%, 100% { opacity: 0.35; }
  50% { opacity: 1; }
}

@keyframes nexo-sweep {
  0% { transform: translateY(0); }
  100% { transform: translateY(42px); }
}

@keyframes nexo-gesture-l {
  0%, 100% { transform: rotate(0deg); }
  50% { transform: rotate(13deg); }
}

@keyframes nexo-gesture-r {
  0%, 100% { transform: rotate(-4deg); }
  50% { transform: rotate(-19deg); }
}

@keyframes nexo-halo {
  0%, 100% { transform: scale(1); opacity: 0.4; }
  50% { transform: scale(1.06); opacity: 0.62; }
}

/* Motion off — expression stays on. The mouth freezes mid-waveform rather than
   collapsing, so a "talking" robot still looks like it's talking. */
@media (prefers-reduced-motion: reduce) {
  .bob,
  .hop,
  .eye,
  .sweep,
  .halo,
  .bulb,
  .is-talking .mouth-bar,
  .is-talking .led,
  .is-talking .arm-l,
  .is-talking .arm-r {
    animation: none;
  }
  .arm,
  .lean,
  .pupil,
  .needle,
  .mouth-bar {
    transition: none;
  }
  .is-talking .mouth-bar { transform: scaleY(0.8); }
  .is-talking .led { opacity: 0.8; }
}
</style>
