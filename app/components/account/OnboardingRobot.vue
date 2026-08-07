<script setup lang="ts">
// NEXO — the onboarding guide. A tin-toy robot with a CRT face plate, drawn as one
// inline SVG so it can be themed by the accent the user just picked and animated
// entirely in CSS (no sprite sheet, no animation library).
//
// The parent sets `state` and the robot performs. Every state composes onto the
// same idle bob, so transitions never snap.
//   idle      — bob, slow blink, occasional glance around
//   listening — head cocks toward you, ears lit: "go on, I'm reading"
//   thinking  — antenna pulses, eyes roll up, one hand to the chin
//   talking   — mouth waveform + chest LEDs run, arms gesture
//   happy     — smile, a hop, every LED lit
//   pointing  — leans and extends an arm toward `dir` (used on tour stops)
//
// It is NOT purely a puppet, though: it watches the pointer. The eyes track the
// cursor and the head cocks a few degrees toward it, which is what makes the
// difference between a drawing and something that seems to notice you. Tracking is
// rAF-coalesced (a pointermove can fire far faster than a frame) and writes two
// CSS custom properties, so the actual movement is done by the compositor rather
// than by re-rendering the SVG. Clicking it earns a reaction.
//
// prefers-reduced-motion drops the motion AND the pointer tracking, but keeps every
// expression (mouth, eyes, LEDs are state, not movement) — a "talking" robot still
// reads as talking.

import { prefersReducedMotion } from '~/onboarding/typewriter'

const props = withDefaults(defineProps<{
  state?: 'idle' | 'listening' | 'thinking' | 'talking' | 'happy' | 'pointing'
  /** Which way to lean and point when state is 'pointing'. */
  dir?: 'left' | 'right'
  /** Hex accent — defaults to the live theme primary. */
  accent?: string | null
  /** Rendered width in px; the SVG scales with it. */
  size?: number
  /** Track the pointer and react to clicks. Off for purely decorative placements. */
  interactive?: boolean
}>(), {
  state: 'idle',
  dir: 'right',
  accent: null,
  size: 132,
  interactive: true
})

const emit = defineEmits<{ boop: [] }>()

const reduced = prefersReducedMotion()
const rootEl = ref<SVGSVGElement | null>(null)

// ---- gaze ----------------------------------------------------------------

// Where NEXO is looking, as a fraction of its own size: -1 = hard left/up,
// +1 = hard right/down. Written to CSS vars, never used to re-render.
const look = reactive({ x: 0, y: 0 })
// Touch screens have no cursor to follow — pointermove there is scroll noise, and
// every write to --lx/--ly restyles the whole SVG subtree. Gate on an EXPLICIT
// coarse pointer (not on matching 'fine'): environments that answer false to
// every media query — test DOMs, odd embedded browsers — keep the tracking.
const coarsePointer = import.meta.client
  ? window.matchMedia?.('(pointer: coarse)').matches ?? false
  : false
const tracking = computed(() => props.interactive && !reduced && !coarsePointer)

let queued: { x: number, y: number } | null = null
let rafId: number | null = null

function flushLook() {
  rafId = null
  const el = rootEl.value
  const p = queued
  queued = null
  if (!el || !p) return
  const r = el.getBoundingClientRect()
  if (!r.width || !r.height) return
  // Measure from the FACE, not the bounding box centre — the eyes sit in the top
  // third, and aiming from the middle makes it look permanently downcast.
  const cx = r.left + r.width / 2
  const cy = r.top + r.height * 0.3
  // Scale against the VIEWPORT, not the robot: the robot is ~150px wide, so
  // dividing by its own size saturated about 240px out and the eyes sat pinned at
  // the stops across most of the screen — which reads as a stare, not as tracking.
  // tanh then keeps the response proportional near the face and saturates smoothly,
  // so it approaches the stops without ever slamming into them.
  const spanX = Math.max(window.innerWidth * 0.4, r.width)
  const spanY = Math.max(window.innerHeight * 0.4, r.height)
  look.x = Math.tanh((p.x - cx) / spanX)
  look.y = Math.tanh((p.y - cy) / spanY)
}

function onPointerMove(e: PointerEvent) {
  queued = { x: e.clientX, y: e.clientY }
  if (rafId == null) rafId = requestAnimationFrame(flushLook)
}

// ---- boop ----------------------------------------------------------------

const booped = ref(false)
let boopTimer: ReturnType<typeof setTimeout> | null = null

/** Poke the robot. A delight, never a requirement — nothing here is the only way
 *  to do anything, so keyboard users lose no capability by not having it. */
function boop() {
  if (!props.interactive) return
  emit('boop')
  if (reduced) return
  booped.value = true
  if (boopTimer) clearTimeout(boopTimer)
  boopTimer = setTimeout(() => { booped.value = false }, 620)
}

onMounted(() => {
  if (tracking.value) window.addEventListener('pointermove', onPointerMove, { passive: true })
})

onBeforeUnmount(() => {
  window.removeEventListener('pointermove', onPointerMove)
  if (rafId != null) cancelAnimationFrame(rafId)
  if (boopTimer) clearTimeout(boopTimer)
})

const rootClass = computed(() => [
  `is-${props.state}`,
  props.state === 'pointing' ? `dir-${props.dir}` : '',
  booped.value ? 'is-booped' : '',
  props.interactive ? 'is-interactive' : ''
])

const isHappy = computed(() => props.state === 'happy' || booped.value)

// Five mouth bars; the index drives the stagger so the waveform reads as speech
// rather than a metronome. Four chest LEDs run the same trick.
const MOUTH_BARS = [0, 1, 2, 3, 4]
const CHEST_LEDS = [0, 1, 2, 3]
</script>

<template>
  <svg
    ref="rootEl"
    class="nexo"
    :class="rootClass"
    :style="{
      width: `${size}px`,
      '--bot-a': accent || 'var(--ui-primary)',
      '--lx': look.x,
      '--ly': look.y
    }"
    viewBox="0 0 120 152"
    fill="none"
    role="img"
    :aria-label="$t('account.onboarding.robotAlt')"
    @click="boop"
  >
    <defs>
      <linearGradient id="nexo-shell" x1="0.2" y1="0" x2="0.8" y2="1">
        <stop offset="0%" stop-color="var(--bot-shell-hi)" />
        <stop offset="55%" stop-color="var(--bot-shell)" />
        <stop offset="100%" stop-color="var(--bot-shell-lo)" />
      </linearGradient>
      <linearGradient id="nexo-glass" x1="0" y1="0" x2="0.4" y2="1">
        <stop offset="0%" stop-color="var(--bot-glass-hi)" />
        <stop offset="100%" stop-color="var(--bot-glass)" />
      </linearGradient>
      <radialGradient id="nexo-glow">
        <stop offset="0%" stop-color="var(--bot-a)" stop-opacity="0.45" />
        <stop offset="100%" stop-color="var(--bot-a)" stop-opacity="0" />
      </radialGradient>
      <!-- Soft specular sheen: the highlight that stops flat fills reading as paper. -->
      <linearGradient id="nexo-sheen" x1="0" y1="0" x2="0.6" y2="1">
        <stop offset="0%" stop-color="#fff" stop-opacity="0.28" />
        <stop offset="60%" stop-color="#fff" stop-opacity="0" />
      </linearGradient>
      <!-- CRT scanlines: one 3-unit tile repeated across the face plate. -->
      <pattern id="nexo-scanlines" width="3" height="3" patternUnits="userSpaceOnUse">
        <rect width="3" height="1.1" fill="rgb(0 0 0 / 22%)" />
      </pattern>
      <clipPath id="nexo-face-clip">
        <rect x="32" y="32" width="56" height="36" rx="8" />
      </clipPath>
    </defs>

    <ellipse class="halo" cx="60" cy="80" rx="58" ry="66" fill="url(#nexo-glow)" />

    <!-- Ground shadow: grounds the robot in space and tightens as it rises. -->
    <ellipse class="shadow" cx="60" cy="147" rx="26" ry="4.5" />

    <g class="bob">
      <g class="hop">
        <g class="lean">
          <!-- ── head assembly (cocks toward the pointer) ─────────────── -->
          <g class="head">
            <line class="antenna-wire" x1="60" y1="24" x2="60" y2="13" />
            <circle class="bulb" cx="60" cy="9" r="4.5" />
            <circle class="bulb-core" cx="60" cy="9" r="1.8" />

            <rect class="shell" x="24" y="22" width="72" height="52" rx="15" />
            <rect class="sheen" x="27" y="25" width="52" height="20" rx="11" />

            <rect class="knob" x="18" y="38" width="6" height="16" rx="3" />
            <rect class="knob" x="96" y="38" width="6" height="16" rx="3" />

            <rect class="bezel" x="29" y="28" width="62" height="44" rx="11" />
            <rect class="glass" x="32" y="32" width="56" height="36" rx="8" />

            <g clip-path="url(#nexo-face-clip)">
              <rect class="sweep" x="32" y="26" width="56" height="7" />

              <g class="eye eye-l">
                <rect class="eye-well" x="40" y="38" width="17" height="15" rx="6" />
                <g class="gaze">
                  <g class="pupil-g">
                    <rect class="pupil" x="44.5" y="41.5" width="8" height="8" rx="3.2" />
                    <circle class="catchlight" cx="46.8" cy="43.8" r="1.4" />
                  </g>
                </g>
              </g>
              <g class="eye eye-r">
                <rect class="eye-well" x="63" y="38" width="17" height="15" rx="6" />
                <g class="gaze">
                  <g class="pupil-g">
                    <rect class="pupil" x="67.5" y="41.5" width="8" height="8" rx="3.2" />
                    <circle class="catchlight" cx="69.8" cy="43.8" r="1.4" />
                  </g>
                </g>
              </g>

              <!-- The mouth gets a well like the eyes do. Without it the bars were
                   a few faint pixels on dark glass and the face read as eyes-only;
                   the recess makes the mouth legible even shut. -->
              <rect class="mouth-well" x="46.5" y="53.5" width="27" height="13" rx="5" />

              <g v-if="!isHappy" class="mouth">
                <rect
                  v-for="i in MOUTH_BARS"
                  :key="i"
                  class="mouth-bar"
                  :style="{ '--i': i }"
                  :x="49.4 + i * 4.6"
                  y="55.5"
                  width="3.4"
                  height="9"
                  rx="1.7"
                />
              </g>
              <path v-else class="smile" d="M50.5 56.5 Q60 65 69.5 56.5" />

              <rect class="scanlines" x="32" y="32" width="56" height="36" />
              <!-- Power-on flash: the tube coming to life on mount. -->
              <rect class="crt-flash" x="32" y="32" width="56" height="36" />
            </g>
          </g>

          <rect class="neck" x="52" y="73" width="16" height="8" rx="3" />

          <g class="arm arm-l">
            <rect class="shell" x="17" y="86" width="10" height="30" rx="5" />
            <circle class="hand" cx="22" cy="119" r="5.5" />
          </g>
          <g class="arm arm-r">
            <rect class="shell" x="93" y="86" width="10" height="30" rx="5" />
            <circle class="hand" cx="98" cy="119" r="5.5" />
          </g>

          <rect class="shell" x="27" y="80" width="66" height="50" rx="13" />
          <rect class="sheen" x="31" y="84" width="30" height="18" rx="9" />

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
          <circle class="dial" cx="60" cy="117" r="7.5" />
          <line class="needle" x1="60" y1="117" x2="60" y2="111.5" />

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
/* The shell palette derives from the live theme tokens so the robot sits in both
   light and dark without a second set of colours. The lightness spread is wide on
   purpose: an earlier, flatter version read as a grey smudge at 92px. */
.nexo {
  --bot-shell-hi: color-mix(in oklch, var(--ui-text) 3%, var(--ui-bg-elevated));
  --bot-shell: color-mix(in oklch, var(--ui-text) 17%, var(--ui-bg-elevated));
  --bot-shell-lo: color-mix(in oklch, var(--ui-text) 30%, var(--ui-bg-elevated));
  --bot-edge: color-mix(in oklch, var(--ui-text) 42%, transparent);
  --bot-glass: color-mix(in oklch, var(--ui-bg) 30%, #04070c);
  --bot-glass-hi: color-mix(in oklch, var(--bot-a) 16%, #0a1018);
  --lx: 0;
  --ly: 0;

  height: auto;
  overflow: visible;
}

.nexo.is-interactive {
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}

.shell {
  fill: url(#nexo-shell);
  stroke: var(--bot-edge);
  stroke-width: 1.3;
}

/* Specular highlights — pointer-transparent so they never eat the click. */
.sheen {
  fill: url(#nexo-sheen);
  pointer-events: none;
}

.knob,
.neck,
.leg {
  fill: var(--bot-shell);
  stroke: var(--bot-edge);
  stroke-width: 1;
}

.knob {
  transition: fill 0.3s ease;
}
/* Ears light up while it reads what you're typing. */
.is-listening .knob {
  fill: color-mix(in oklch, var(--bot-a) 55%, var(--bot-shell));
}

.foot { fill: color-mix(in oklch, var(--ui-text) 38%, var(--ui-bg-elevated)); }

.hand {
  fill: var(--bot-shell);
  stroke: var(--bot-edge);
  stroke-width: 1.3;
}

.bezel { fill: color-mix(in oklch, var(--ui-text) 34%, var(--ui-bg-elevated)); }
.glass { fill: url(#nexo-glass); }

.shadow {
  fill: rgb(0 0 0 / 38%);
  animation: nexo-shadow 3.6s ease-in-out infinite;
}

.scanlines {
  fill: url(#nexo-scanlines);
  opacity: 0.3;
  pointer-events: none;
}

.sweep {
  fill: var(--bot-a);
  opacity: 0.13;
  animation: nexo-sweep 4.2s linear infinite;
}

.crt-flash {
  fill: var(--bot-a);
  opacity: 0;
  pointer-events: none;
  animation: nexo-power-on 0.75s ease-out 1;
}

/* ── head + gaze ──────────────────────────────────────────────────────── */
/* The head cocks a couple of degrees toward the pointer. Small on purpose: past
   ~4deg it stops reading as attention and starts reading as a broken neck. */
.head {
  transform-box: view-box;
  transform-origin: 60px 74px;
  transform: rotate(calc(var(--lx) * 3deg)) translate(calc(var(--lx) * 1.4px), calc(var(--ly) * 1px));
}
.is-listening .head { transform: rotate(calc(-7deg + var(--lx) * 3deg)); }
.is-thinking .head { transform: rotate(calc(5deg + var(--lx) * 2deg)); }

.eye-well {
  fill: color-mix(in oklch, var(--bot-a) 20%, #05080e);
  stroke: color-mix(in oklch, var(--bot-a) 55%, transparent);
  stroke-width: 1.1;
}

/* Gaze is rAF-driven, so it must NOT have a transition — a transition here fights
   the per-frame updates and the eyes lag behind the cursor by a visible beat. */
.gaze {
  transform-box: view-box;
  transform: translate(calc(var(--lx) * 3px), calc(var(--ly) * 2.2px));
}

/* State-driven eye positions live on the inner group, so they compose with the
   gaze translate above instead of overwriting it. */
.pupil-g {
  transform-box: view-box;
  transition: transform 0.35s cubic-bezier(0.2, 0.7, 0.2, 1);
}
.is-thinking .pupil-g { transform: translate(-1.5px, -2.5px); }
.is-pointing.dir-right .pupil-g { transform: translateX(2px); }
.is-pointing.dir-left .pupil-g { transform: translateX(-2px); }

.pupil {
  fill: var(--bot-a);
  filter: drop-shadow(0 0 4px var(--bot-a));
}

/* The single most life-giving detail: a highlight in the eye. */
.catchlight {
  fill: #fff;
  opacity: 0.9;
}

.eye {
  transform-box: view-box;
  transform-origin: center;
  animation: nexo-blink 5.4s ease-in-out infinite;
}
.eye-r { animation-delay: 0.06s; }

.mouth-well {
  fill: color-mix(in oklch, var(--bot-a) 14%, #05080e);
  stroke: color-mix(in oklch, var(--bot-a) 38%, transparent);
  stroke-width: 1;
}

.mouth-bar {
  fill: var(--bot-a);
  /* Glow, like the pupils. Without it the bars vanished into the glass at the
     150px the terminal actually renders this at. */
  filter: drop-shadow(0 0 3px var(--bot-a));
  transform-box: view-box;
  transform-origin: center;
  /* Visible at rest: the old 0.34 was a ~3px sliver that read as "no mouth". */
  transform: scaleY(0.62);
  transition: transform 0.2s ease;
}

.is-talking .mouth-bar {
  animation: nexo-wave 0.62s ease-in-out infinite;
  animation-delay: calc(var(--i) * 0.08s);
}
/* Mouth closed while it reads you — but still a visible line, not a vanishing act. */
.is-listening .mouth-bar { transform: scaleY(0.42); }

.smile {
  fill: none;
  stroke: var(--bot-a);
  stroke-width: 3.2;
  stroke-linecap: round;
  filter: drop-shadow(0 0 5px var(--bot-a));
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
.bulb-core {
  fill: #fff;
  opacity: 0.75;
  pointer-events: none;
}

.is-thinking .bulb,
.is-talking .bulb { animation: nexo-bulb 1.1s ease-in-out infinite; }
.is-happy .bulb,
.is-booped .bulb {
  opacity: 1;
  filter: drop-shadow(0 0 8px var(--bot-a));
}

/* ── chest ────────────────────────────────────────────────────────────── */
.chest { fill: color-mix(in oklch, var(--ui-text) 30%, var(--ui-bg-elevated)); }

.led {
  fill: var(--bot-a);
  opacity: 0.22;
  transition: opacity 0.25s ease;
}
.is-talking .led {
  animation: nexo-led 0.9s ease-in-out infinite;
  animation-delay: calc(var(--i) * 0.11s);
}
.is-listening .led {
  animation: nexo-led 1.8s ease-in-out infinite;
  animation-delay: calc(var(--i) * 0.22s);
}
.is-happy .led,
.is-booped .led {
  opacity: 1;
  filter: drop-shadow(0 0 6px var(--bot-a));
}

.dial {
  fill: color-mix(in oklch, var(--ui-text) 30%, var(--ui-bg-elevated));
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
.is-listening .needle { transform: rotate(-14deg); }
.is-happy .needle { transform: rotate(120deg); }
.is-booped .needle { transform: rotate(340deg); }

/* ── arms ─────────────────────────────────────────────────────────────── */
.arm {
  transform-box: view-box;
  transition: transform 0.45s cubic-bezier(0.3, 1.2, 0.4, 1);
}
.arm-l { transform-origin: 22px 90px; }
.arm-r { transform-origin: 98px 90px; }

.is-talking .arm-l { animation: nexo-gesture-l 2.4s ease-in-out infinite; }
.is-talking .arm-r { animation: nexo-gesture-r 2.4s ease-in-out infinite; }
.is-thinking .arm-r { transform: rotate(-112deg); }
.is-happy .arm-l,
.is-booped .arm-l { transform: rotate(38deg); }
.is-happy .arm-r,
.is-booped .arm-r { transform: rotate(-38deg); }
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
/* A poke gets a squash-and-stretch rather than a hop, so it reads as a reaction
   TO something rather than the same celebration the send-off uses. */
.is-booped .hop { animation: nexo-boop 0.6s cubic-bezier(0.3, 1.5, 0.4, 1) 1; }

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
  pointer-events: none;
}
.is-happy .halo,
.is-booped .halo { opacity: 0.95; }

/* ── keyframes ────────────────────────────────────────────────────────── */
@keyframes nexo-bob {
  0%, 100% { transform: translateY(0); }
  50% { transform: translateY(-3.5px); }
}

/* Counter-animates the bob: the shadow tightens as the robot rises. */
@keyframes nexo-shadow {
  0%, 100% { transform: scale(1); opacity: 0.38; }
  50% { transform: scale(0.86); opacity: 0.26; }
}

@keyframes nexo-hop {
  0% { transform: translateY(0) scaleY(1); }
  30% { transform: translateY(-9px) scaleY(1.04); }
  60% { transform: translateY(0) scaleY(0.94); }
  100% { transform: translateY(0) scaleY(1); }
}

@keyframes nexo-boop {
  0% { transform: scale(1, 1); }
  28% { transform: scale(1.1, 0.88) translateY(3px); }
  60% { transform: scale(0.95, 1.07) translateY(-4px); }
  100% { transform: scale(1, 1); }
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

@keyframes nexo-power-on {
  0% { opacity: 0.85; }
  40% { opacity: 0.12; }
  55% { opacity: 0.5; }
  100% { opacity: 0; }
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
  50% { transform: scale(1.06); opacity: 0.65; }
}

/* Phone/tablet lite mode. SVG-interior animation is main-thread paint (no
   compositor help), and every animated drop-shadow re-rasterizes its filter per
   frame — together they ate the frame budget on mobile GPUs. So on coarse
   pointers the glows go and the ambient loops (bob, halo, sweep, shadow) stop;
   what stays is everything that carries STATE: blinks, the talking mouth and
   LEDs, arm poses, the hop. The robot still performs — it just stops idling
   at 60fps. */
@media (pointer: coarse), (max-width: 640px) {
  .nexo :is(.pupil, .mouth-bar, .smile, .bulb, .led, .halo) { filter: none; }
  .bob,
  .shadow,
  .halo { animation: none; }
  .sweep { animation: none; opacity: 0; }
}

/* Motion off — expression stays on. The mouth freezes mid-waveform rather than
   collapsing, so a "talking" robot still looks like it's talking. Pointer tracking
   is disabled at the source (no listener is attached), so --lx/--ly stay at 0. */
@media (prefers-reduced-motion: reduce) {
  .bob,
  .hop,
  .eye,
  .sweep,
  .halo,
  .shadow,
  .bulb,
  .crt-flash,
  .is-talking .mouth-bar,
  .is-talking .led,
  .is-listening .led,
  .is-talking .arm-l,
  .is-talking .arm-r {
    animation: none;
  }
  .crt-flash { opacity: 0; }
  .arm,
  .lean,
  .head,
  .pupil-g,
  .needle,
  .mouth-bar,
  .knob { transition: none; }
  .is-talking .mouth-bar { transform: scaleY(0.8); }
  .is-talking .led { opacity: 0.8; }
}
</style>
