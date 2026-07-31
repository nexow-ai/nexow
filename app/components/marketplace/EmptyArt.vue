<script setup lang="ts">
// The animated centrepiece of an empty marketplace shelf.
//
// An empty shelf used to be a grey store glyph and one line of apology — and it is
// the FIRST thing every visitor sees while the marketplace is young, on six shelves
// at once. So each shelf gets a small piece of art that says what it is FOR: cards
// stacking for widgets, tiles assembling for screens, a deck shuffling for
// workspaces, a bot blinking, an agent's tools orbiting, a palette shifting hue —
// and the seller's two ledgers get their own (a price tag, a receipt).
//
// It answers back, too: the art leans toward the pointer and a click sets off a
// spark burst, so an empty shelf is at least something to poke at while there is
// nothing to install.
//
// Motion is CSS-only and every animation stops under prefers-reduced-motion. The
// pointer lean is gated on the same query in JS, because a transform written to a
// style attribute is not something a media query can switch off.

/** Every shelf that can come up empty: the six asset kinds, plus the seller's two
 *  ledgers (which are empty for their own reasons). Kept as a literal union rather
 *  than importing AssetKind so the art component stays free of the wire types. */
type EmptyArtKind =
  | 'widget'
  | 'screen'
  | 'workspace'
  | 'bot'
  | 'agent'
  | 'theme'
  | 'listings'
  | 'purchases'

const props = defineProps<{
  kind: EmptyArtKind
  /** What a screen reader is told the art does — it is a button, not decoration. */
  label: string
}>()

// The lean, as two unitless -1..1 numbers the stylesheet multiplies into degrees.
const leanX = ref(0)
const leanY = ref(0)
// Bumping this remounts the burst group, which is what restarts its animation —
// re-triggering a CSS animation any other way needs a forced reflow.
const burst = ref(0)
const reduced = ref(false)

let query: MediaQueryList | null = null
function onQueryChange(e: MediaQueryListEvent | MediaQueryList) {
  reduced.value = e.matches
  if (e.matches) {
    leanX.value = 0
    leanY.value = 0
  }
}

onMounted(() => {
  query = window.matchMedia('(prefers-reduced-motion: reduce)')
  onQueryChange(query)
  query.addEventListener('change', onQueryChange)
})
onBeforeUnmount(() => query?.removeEventListener('change', onQueryChange))

function onMove(e: PointerEvent) {
  if (reduced.value) return
  const box = (e.currentTarget as HTMLElement).getBoundingClientRect()
  if (!box.width || !box.height) return
  leanX.value = Math.max(-1, Math.min(1, ((e.clientX - box.left) / box.width) * 2 - 1))
  leanY.value = Math.max(-1, Math.min(1, ((e.clientY - box.top) / box.height) * 2 - 1))
}

function rest() {
  leanX.value = 0
  leanY.value = 0
}

/** A click (or Enter/Space — it is a real button) throws sparks. */
function spark() {
  burst.value += 1
}

// Fixed geometry rather than Math.random: the burst has to look the same on the
// server's first paint and on the client's, and a deterministic ring reads as a
// burst anyway.
const BURST = Array.from({ length: 10 }, (_, i) => {
  const angle = (i / 10) * Math.PI * 2
  return {
    x: Math.round(Math.cos(angle) * 46),
    y: Math.round(Math.sin(angle) * 34),
    r: 1.4 + (i % 3) * 0.5,
    delay: (i % 5) * 0.04
  }
})

/** Ambient motes: the same drifting specks behind every kind, so six different
 *  drawings still read as one place. */
const MOTES = [
  { x: 26, y: 30, r: 1.8, d: 0 },
  { x: 132, y: 40, r: 1.4, d: 1.1 },
  { x: 36, y: 82, r: 1.2, d: 2.2 },
  { x: 126, y: 78, r: 1.9, d: 0.6 },
  { x: 80, y: 14, r: 1.3, d: 1.7 }
] as const

/** The four tiles of the screen wireframe, in the order they assemble. */
const SCREEN_TILES = [
  { x: 42, y: 44, w: 34, h: 16 },
  { x: 80, y: 44, w: 38, h: 16 },
  { x: 42, y: 64, w: 18, h: 14 },
  { x: 64, y: 64, w: 54, h: 14 }
] as const

/** The workspace deck: three screens, back to front. */
const DECK = [
  { x: 30, y: 22, o: 0.35, i: 0 },
  { x: 38, y: 32, o: 0.6, i: 1 },
  { x: 46, y: 42, o: 1, i: 2 }
] as const

/** An agent's tools, orbiting its core at their own speeds. */
const TOOL_NODES = [
  { r: 40, size: 5, dur: '13s', dir: 'normal', glyph: 'M-2 0h4M0 -2v4' },
  { r: 30, size: 4.2, dur: '9s', dir: 'reverse', glyph: 'M-2 -1h4M-2 1h4' },
  { r: 46, size: 3.6, dur: '17s', dir: 'normal', glyph: 'M0 -2v4' }
] as const

/** The theme fan: five chips, each lifting a beat after the last. */
const SWATCHES = [
  { x: 44, y: 36, fill: '#f97316' },
  { x: 60, y: 32, fill: '#ec4899' },
  { x: 76, y: 30, fill: '#a855f7' },
  { x: 92, y: 32, fill: '#3b82f6' },
  { x: 108, y: 36, fill: '#22d3ee' }
] as const

/** Receipt rows, printed one after another. */
const RECEIPT_ROWS = [
  { y: 44, w: 30 },
  { y: 51, w: 22 },
  { y: 58, w: 34 },
  { y: 65, w: 18 }
] as const
</script>

<template>
  <button
    type="button"
    class="art"
    :class="`art--${props.kind}`"
    :aria-label="props.label"
    :style="{ '--lean-x': leanX, '--lean-y': leanY }"
    @pointermove="onMove"
    @pointerleave="rest"
    @blur="rest"
    @click="spark"
  >
    <span class="art-glow" aria-hidden="true" />

    <svg class="art-svg" viewBox="0 0 160 112" fill="none" aria-hidden="true">
      <!-- Ambient frame: two counter-rotating guides, drifting motes and the soft
           shadow the art floats over. -->
      <ellipse cx="80" cy="98" rx="30" ry="4.5" class="art-shadow" />
      <circle cx="80" cy="54" r="46" class="art-orbit" />
      <circle cx="80" cy="54" r="34" class="art-orbit art-orbit--inner" />
      <circle
        v-for="(mote, i) in MOTES"
        :key="`mote-${i}`"
        :cx="mote.x"
        :cy="mote.y"
        :r="mote.r"
        class="art-mote"
        :style="{ '--d': `${mote.d}s` }"
      />

      <!-- Widgets: a deck of cards, the top one alive with a drawing sparkline. -->
      <g v-if="props.kind === 'widget'" class="art-piece">
        <rect x="54" y="24" width="52" height="34" rx="7" class="card card--3" />
        <rect x="49" y="31" width="62" height="40" rx="8" class="card card--2" />
        <g class="card-front">
          <rect x="44" y="38" width="72" height="48" rx="9" class="card card--1" />
          <rect x="52" y="46" width="22" height="4" rx="2" class="bar bar--accent" />
          <rect x="52" y="55" width="40" height="3" rx="1.5" class="bar" />
          <path d="M52 78 L64 68 L74 73 L86 60 L98 66 L110 54" class="draw-line" />
          <circle cx="110" cy="54" r="2.6" class="draw-head" />
        </g>
      </g>

      <!-- Screens: a dashboard that assembles itself, tile after tile. -->
      <g v-else-if="props.kind === 'screen'" class="art-piece">
        <rect x="36" y="26" width="88" height="60" rx="9" class="frame" />
        <path d="M36 38 H124" class="frame-split" />
        <circle cx="43" cy="32" r="1.7" class="frame-dot" />
        <circle cx="49" cy="32" r="1.7" class="frame-dot" />
        <circle cx="55" cy="32" r="1.7" class="frame-dot" />
        <rect
          v-for="(tile, i) in SCREEN_TILES"
          :key="`tile-${i}`"
          :x="tile.x"
          :y="tile.y"
          :width="tile.w"
          :height="tile.h"
          rx="4"
          class="tile"
          :style="{ '--i': i }"
        />
      </g>

      <!-- Workspaces: three screens shuffling as one deck. -->
      <g v-else-if="props.kind === 'workspace'" class="art-piece">
        <g
          v-for="card in DECK"
          :key="`deck-${card.i}`"
          class="deck-card"
          :style="{ '--i': card.i, '--o': card.o }"
        >
          <rect :x="card.x" :y="card.y" width="76" height="46" rx="8" class="frame" />
          <path :d="`M${card.x} ${card.y + 11} H${card.x + 76}`" class="frame-split" />
          <rect :x="card.x + 7" :y="card.y + 17" width="28" height="10" rx="3" class="tile tile--static" />
          <rect :x="card.x + 39" :y="card.y + 17" width="30" height="10" rx="3" class="tile tile--static" />
          <rect :x="card.x + 7" :y="card.y + 31" width="62" height="8" rx="3" class="tile tile--static" />
        </g>
      </g>

      <!-- Bots: one that blinks, ticks and keeps a pulse. -->
      <g v-else-if="props.kind === 'bot'" class="art-piece">
        <g class="gear">
          <circle cx="116" cy="76" r="7.5" class="gear-ring" />
          <circle cx="116" cy="76" r="2.6" class="gear-hub" />
        </g>
        <path d="M80 34 V22" class="antenna" />
        <circle cx="80" cy="19" r="3.4" class="antenna-tip" />
        <rect x="52" y="34" width="56" height="42" rx="14" class="bot-head" />
        <circle cx="68" cy="52" r="4.2" class="eye" />
        <circle cx="92" cy="52" r="4.2" class="eye eye--right" />
        <rect x="70" y="64" width="20" height="3" rx="1.5" class="bot-mouth" />
        <path d="M24 88 H48 L52 78 L58 96 L64 86 H136" class="pulse-line" />
      </g>

      <!-- Agents: a core with its tools in orbit and a heartbeat going out. -->
      <g v-else-if="props.kind === 'agent'" class="art-piece">
        <circle cx="80" cy="54" r="22" class="core-ping" />
        <circle cx="80" cy="54" r="22" class="core-ping core-ping--late" />
        <circle cx="80" cy="54" r="23" class="core-halo" />
        <circle cx="80" cy="54" r="16" class="core-body" />
        <path d="M71 54h4l3-6 4 12 3-6h4" class="core-wave" />
        <g
          v-for="(node, i) in TOOL_NODES"
          :key="`node-${i}`"
          class="tool-orbit"
          :style="{ animationDuration: node.dur, animationDirection: node.dir }"
        >
          <g :style="{ transform: `translate(${80 + node.r}px, 54px)` }">
            <rect
              :x="-node.size"
              :y="-node.size"
              :width="node.size * 2"
              :height="node.size * 2"
              rx="2.5"
              class="tool-node"
            />
            <path :d="node.glyph" class="tool-glyph" />
          </g>
        </g>
      </g>

      <!-- Themes: a fan of chips drifting through the spectrum. -->
      <g v-else-if="props.kind === 'theme'" class="art-piece">
        <g class="swatch-fan">
          <rect
            v-for="(swatch, i) in SWATCHES"
            :key="`swatch-${i}`"
            :x="swatch.x"
            :y="swatch.y"
            width="12"
            height="44"
            rx="5"
            class="swatch"
            :fill="swatch.fill"
            :style="{ '--i': i }"
          />
        </g>
        <path d="M112 24c3 4 5 6.5 5 8.6a5 5 0 0 1-10 0c0-2.1 2-4.6 5-8.6z" class="drop" />
      </g>

      <!-- Listings: an unpriced tag on the hook. -->
      <g v-else-if="props.kind === 'listings'" class="art-piece">
        <path d="M52 22 H108" class="rail" />
        <path d="M80 22 V30" class="tag-string" />
        <g class="tag">
          <!-- A real tag silhouette: square shoulders, a punched eyelet, and the
               point that makes it read as a price tag and not another card. -->
          <path
            d="M64 30 H90 a4 4 0 0 1 2.8 1.2 L108 46.4 a5 5 0 0 1 0 7.2 L86 76 a5 5 0 0 1-7.2 0 L63.6 60.8 A4 4 0 0 1 62 58 V32 a2 2 0 0 1 2-2 z"
            class="tag-body"
          />
          <circle cx="72" cy="40" r="3.6" class="tag-hole" />
          <path d="M78 50 L92 64" class="bar-line" />
          <path d="M84 44 L98 58" class="bar-line bar-line--accent" />
        </g>
        <g class="coin">
          <circle cx="118" cy="80" r="9" class="coin-body" />
          <path d="M118 74.5 v11 M115 77 h6 M115 83 h6" class="coin-mark" />
        </g>
      </g>

      <!-- Purchases: a receipt printing out of nothing. -->
      <g v-else class="art-piece">
        <g class="paper">
          <path
            d="M58 30 H102 V82 l-5.5 -4 -5.5 4 -5.5 -4 -5.5 4 -5.5 -4 -5.5 4 -5.5 -4 -5.5 4 z"
            class="paper-body"
          />
          <rect
            v-for="(row, i) in RECEIPT_ROWS"
            :key="`row-${i}`"
            x="65"
            :y="row.y"
            :width="row.w"
            height="3"
            rx="1.5"
            class="receipt-row"
            :style="{ '--i': i }"
          />
          <circle cx="93" cy="70" r="6" class="stamp" />
          <path d="M90 70 l2.2 2.4 4-4.8" class="stamp-tick" />
        </g>
        <!-- The slot the paper comes out of, drawn over it. -->
        <path d="M50 22 H110" class="rail" />
        <rect x="46" y="24" width="68" height="10" rx="4" class="printer" />
        <rect x="54" y="31" width="52" height="2" rx="1" class="printer-slot" />
      </g>

      <!-- Sparks, on demand. -->
      <g v-if="burst" :key="burst" class="burst">
        <circle cx="80" cy="54" r="10" class="burst-ring" />
        <circle
          v-for="(dot, i) in BURST"
          :key="`burst-${i}`"
          cx="80"
          cy="54"
          :r="dot.r"
          class="burst-dot"
          :style="{ '--bx': `${dot.x}px`, '--by': `${dot.y}px`, '--d': `${dot.delay}s` }"
        />
      </g>
    </svg>
  </button>
</template>

<style scoped>
.art {
  position: relative;
  display: block;
  width: min(13rem, 62%);
  aspect-ratio: 160 / 112;
  cursor: pointer;
  /* Stated rather than inherited: a <button> carries a platform background and
     border, and this one must be nothing but the drawing. */
  padding: 0;
  border: 0;
  background: transparent;
  border-radius: 1rem;
  -webkit-tap-highlight-color: transparent;
}

.art:focus-visible {
  outline: 2px solid color-mix(in oklch, var(--ui-primary) 70%, transparent);
  outline-offset: 4px;
}

.art-glow {
  position: absolute;
  inset: 8% 4% 12%;
  border-radius: 999px;
  background: radial-gradient(
    circle at 50% 46%,
    color-mix(in oklch, var(--ui-primary) 18%, transparent),
    transparent 66%
  );
  opacity: 0.75;
  transition: opacity 0.4s ease;
}

.art:hover .art-glow {
  opacity: 1;
}

.art-svg {
  position: relative;
  display: block;
  width: 100%;
  height: 100%;
  overflow: visible;
  transform: perspective(620px) rotateY(calc(var(--lean-x, 0) * 9deg))
    rotateX(calc(var(--lean-y, 0) * -9deg)) translate3d(calc(var(--lean-x, 0) * 3px), calc(var(--lean-y, 0) * 3px), 0);
  transition: transform 0.28s cubic-bezier(0.22, 1, 0.36, 1);
}

/* ---- Ambient frame ---------------------------------------------------------- */

/* Every scaling animation below names its own origin. An SVG element's default
   transform-origin is the view-box corner, so a scale() without one does not grow
   in place — it slides the shape toward 0,0. */
.art-shadow {
  fill: color-mix(in oklch, var(--ui-text-dimmed) 22%, transparent);
  transform-origin: 80px 98px;
  animation: shadow-breathe 5s ease-in-out infinite;
}

.art-orbit {
  fill: none;
  stroke: var(--ui-border);
  stroke-width: 1;
  stroke-dasharray: 3 8;
  stroke-opacity: 0.6;
  transform-origin: 80px 54px;
  animation: orbit-spin 26s linear infinite;
}

.art-orbit--inner {
  stroke-dasharray: 2 6;
  stroke-opacity: 0.4;
  animation-duration: 34s;
  animation-direction: reverse;
}

.art-mote {
  fill: color-mix(in oklch, var(--ui-primary) 55%, transparent);
  animation: mote-drift 6s ease-in-out infinite;
  animation-delay: var(--d);
}

.art-piece {
  animation: piece-float 6s ease-in-out infinite;
}

/* ---- Shared parts ----------------------------------------------------------- */

.card,
.frame,
.bot-head,
.tag-body,
.paper-body,
.printer {
  fill: color-mix(in oklch, var(--ui-bg-elevated) 92%, transparent);
  stroke: var(--ui-border);
  stroke-width: 1.2;
}

.bar {
  fill: color-mix(in oklch, var(--ui-text-dimmed) 45%, transparent);
}

.bar--accent {
  fill: color-mix(in oklch, var(--ui-primary) 70%, transparent);
}

.tile {
  fill: color-mix(in oklch, var(--ui-primary) 16%, transparent);
  stroke: color-mix(in oklch, var(--ui-primary) 34%, transparent);
  stroke-width: 0.8;
  transform-box: fill-box;
  transform-origin: center;
  animation: tile-in 4.8s ease-in-out infinite;
  animation-delay: calc(var(--i, 0) * 0.28s);
}

.tile--static {
  animation: none;
}

.frame-split {
  stroke: var(--ui-border);
  stroke-width: 1;
}

.frame-dot {
  fill: color-mix(in oklch, var(--ui-text-dimmed) 55%, transparent);
}

.rail {
  stroke: var(--ui-border);
  stroke-width: 1.4;
  stroke-linecap: round;
}

/* ---- Widgets ---------------------------------------------------------------- */

.card--3 {
  animation: card-lift 5.5s ease-in-out infinite;
  opacity: 0.5;
}

.card--2 {
  animation: card-lift 5.5s ease-in-out 0.25s infinite;
  opacity: 0.75;
}

.card-front {
  animation: card-lift 5.5s ease-in-out 0.5s infinite;
}

.card--1 {
  stroke: color-mix(in oklch, var(--ui-primary) 45%, var(--ui-border));
}

.draw-line {
  stroke: var(--ui-primary);
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
  stroke-dasharray: 90;
  animation: draw 4.5s ease-in-out infinite;
}

.draw-head {
  fill: var(--ui-primary);
  transform-box: fill-box;
  transform-origin: center;
  animation: head-pop 4.5s ease-in-out infinite;
}

/* ---- Workspaces ------------------------------------------------------------- */

.deck-card {
  opacity: var(--o);
  animation: deck-shuffle 6s ease-in-out infinite;
  animation-delay: calc(var(--i) * 0.35s);
}

/* ---- Bots ------------------------------------------------------------------- */

.antenna {
  stroke: var(--ui-border);
  stroke-width: 2;
  stroke-linecap: round;
}

.antenna-tip {
  fill: var(--ui-primary);
  transform-origin: 80px 19px;
  animation: tip-pulse 2.2s ease-in-out infinite;
}

.eye {
  fill: color-mix(in oklch, var(--ui-primary) 80%, transparent);
  transform-origin: 68px 52px;
  animation: blink 5s ease-in-out infinite;
}

.eye--right {
  transform-origin: 92px 52px;
}

.bot-mouth {
  fill: color-mix(in oklch, var(--ui-text-dimmed) 50%, transparent);
}

.gear-ring {
  fill: none;
  stroke: color-mix(in oklch, var(--ui-primary) 50%, transparent);
  stroke-width: 3.4;
  stroke-dasharray: 3.2 4;
  transform-origin: 116px 76px;
  animation: orbit-spin 9s linear infinite;
}

.gear-hub {
  fill: color-mix(in oklch, var(--ui-bg-elevated) 92%, transparent);
  stroke: var(--ui-border);
  stroke-width: 1;
}

/* One beat travelling the width of the art. The dash pattern is one period long
   (the path is ~137 units), so a single pulse crosses per cycle. */
.pulse-line {
  stroke: color-mix(in oklch, var(--ui-primary) 65%, transparent);
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
  stroke-dasharray: 34 116;
  animation: pulse-travel 3.4s linear infinite;
}

/* ---- Agents ----------------------------------------------------------------- */

.core-halo {
  fill: color-mix(in oklch, var(--ui-primary) 12%, transparent);
}

.core-body {
  fill: color-mix(in oklch, var(--ui-bg-elevated) 94%, transparent);
  stroke: color-mix(in oklch, var(--ui-primary) 55%, var(--ui-border));
  stroke-width: 1.4;
}

.core-wave {
  fill: none;
  stroke: var(--ui-primary);
  stroke-width: 1.8;
  stroke-linecap: round;
  transform-origin: 80px 54px;
  animation: tip-pulse 2.6s ease-in-out infinite;
}

.core-ping {
  fill: none;
  stroke: color-mix(in oklch, var(--ui-primary) 45%, transparent);
  stroke-width: 1.2;
  transform-origin: 80px 54px;
  animation: ping 3.2s ease-out infinite;
}

.core-ping--late {
  animation-delay: 1.6s;
}

.tool-orbit {
  transform-origin: 80px 54px;
  animation-name: orbit-spin;
  animation-timing-function: linear;
  animation-iteration-count: infinite;
}

.tool-node {
  fill: color-mix(in oklch, var(--ui-primary) 22%, var(--ui-bg-elevated));
  stroke: color-mix(in oklch, var(--ui-primary) 75%, transparent);
  stroke-width: 1.2;
}

.tool-glyph {
  stroke: var(--ui-primary);
  stroke-width: 1.4;
  stroke-linecap: round;
}

/* ---- Themes ----------------------------------------------------------------- */

.swatch-fan {
  animation: hue-drift 14s linear infinite;
}

.swatch {
  fill-opacity: 0.85;
  stroke: color-mix(in oklch, var(--ui-bg) 60%, transparent);
  stroke-width: 1;
  animation: swatch-lift 3.6s ease-in-out infinite;
  animation-delay: calc(var(--i) * 0.16s);
}

.drop {
  fill: var(--ui-primary);
  animation: drop-fall 3.8s ease-in-out infinite;
}

/* ---- Listings --------------------------------------------------------------- */

.tag-string {
  stroke: var(--ui-border);
  stroke-width: 1.6;
  stroke-linecap: round;
}

.tag {
  transform-origin: 80px 26px;
  animation: swing 4.6s ease-in-out infinite;
}

.tag-body {
  stroke: color-mix(in oklch, var(--ui-primary) 45%, var(--ui-border));
}

.tag-hole {
  fill: color-mix(in oklch, var(--ui-bg) 80%, transparent);
  stroke: var(--ui-border);
  stroke-width: 1;
}

.bar-line {
  stroke: color-mix(in oklch, var(--ui-text-dimmed) 55%, transparent);
  stroke-width: 3;
  stroke-linecap: round;
}

.bar-line--accent {
  stroke: color-mix(in oklch, var(--ui-primary) 70%, transparent);
}

.coin {
  transform-origin: 118px 80px;
  animation: coin-flip 4.2s ease-in-out infinite;
}

.coin-body {
  fill: color-mix(in oklch, var(--ui-primary) 20%, var(--ui-bg-elevated));
  stroke: color-mix(in oklch, var(--ui-primary) 60%, transparent);
  stroke-width: 1.4;
}

.coin-mark {
  stroke: var(--ui-primary);
  stroke-width: 1.4;
  stroke-linecap: round;
}

/* ---- Purchases -------------------------------------------------------------- */

/* The paper grows out of the slot rather than sliding down through it: the printer
   is drawn over the top edge, so scaling from that edge is what "printing" looks
   like without the sheet ever appearing above the machine.
   User-space origin, not `fill-box`: a group's bounding box is not a reference box
   Chrome resolves reliably here, and the sheet collapses to nothing when it can't. */
.paper {
  transform-origin: 80px 30px;
  animation: paper-feed 5.4s ease-in-out infinite;
}

.printer-slot {
  fill: color-mix(in oklch, var(--ui-text-dimmed) 45%, transparent);
}

.stamp {
  fill: none;
  stroke: color-mix(in oklch, var(--ui-primary) 65%, transparent);
  stroke-width: 1.4;
  transform-origin: 93px 70px;
  animation: stamp-pop 5.4s ease-out 2.4s infinite;
}

.stamp-tick {
  fill: none;
  stroke: var(--ui-primary);
  stroke-width: 1.6;
  stroke-linecap: round;
  stroke-linejoin: round;
  transform-origin: 93px 70px;
  animation: stamp-pop 5.4s ease-out 2.5s infinite;
}

.receipt-row {
  fill: color-mix(in oklch, var(--ui-text-dimmed) 50%, transparent);
  transform-box: fill-box;
  transform-origin: left center;
  animation: row-print 5.4s ease-in-out infinite;
  animation-delay: calc(0.3s + var(--i) * 0.22s);
}

/* ---- Sparks ----------------------------------------------------------------- */

.burst-dot {
  fill: var(--ui-primary);
  transform-box: fill-box;
  transform-origin: center;
  animation: burst-out 0.7s cubic-bezier(0.22, 1, 0.36, 1) both;
  animation-delay: var(--d);
}

.burst-ring {
  fill: none;
  stroke: color-mix(in oklch, var(--ui-primary) 60%, transparent);
  stroke-width: 2;
  transform-origin: 80px 54px;
  animation: ping 0.75s cubic-bezier(0.22, 1, 0.36, 1) both;
}

/* ---- Keyframes -------------------------------------------------------------- */

@keyframes orbit-spin {
  to {
    transform: rotate(360deg);
  }
}

@keyframes piece-float {
  0%,
  100% {
    transform: translateY(0);
  }
  50% {
    transform: translateY(-3px);
  }
}

@keyframes shadow-breathe {
  0%,
  100% {
    transform: scaleX(1);
    opacity: 0.9;
  }
  50% {
    transform: scaleX(0.88);
    opacity: 0.6;
  }
}

@keyframes mote-drift {
  0%,
  100% {
    transform: translate(0, 0);
    opacity: 0.35;
  }
  50% {
    transform: translate(3px, -6px);
    opacity: 0.9;
  }
}

@keyframes card-lift {
  0%,
  100% {
    transform: translateY(0);
  }
  50% {
    transform: translateY(-4px);
  }
}

@keyframes draw {
  0% {
    stroke-dashoffset: 90;
  }
  45%,
  80% {
    stroke-dashoffset: 0;
  }
  100% {
    stroke-dashoffset: 90;
  }
}

@keyframes head-pop {
  0%,
  35% {
    opacity: 0;
    transform: scale(0.4);
  }
  50%,
  80% {
    opacity: 1;
    transform: scale(1);
  }
  100% {
    opacity: 0;
    transform: scale(0.4);
  }
}

@keyframes tile-in {
  0% {
    opacity: 0.1;
    transform: translateY(5px) scale(0.94);
  }
  14%,
  76% {
    opacity: 1;
    transform: none;
  }
  100% {
    opacity: 0.1;
    transform: translateY(5px) scale(0.94);
  }
}

@keyframes deck-shuffle {
  0%,
  100% {
    transform: translate(0, 0);
  }
  40% {
    transform: translate(-4px, -3px);
  }
  70% {
    transform: translate(2px, 2px);
  }
}

@keyframes tip-pulse {
  0%,
  100% {
    opacity: 0.55;
    transform: scale(0.9);
  }
  50% {
    opacity: 1;
    transform: scale(1.15);
  }
}

@keyframes blink {
  0%,
  42%,
  100% {
    transform: scaleY(1);
  }
  46%,
  50% {
    transform: scaleY(0.12);
  }
  54% {
    transform: scaleY(1);
  }
}

@keyframes pulse-travel {
  from {
    stroke-dashoffset: 150;
  }
  to {
    stroke-dashoffset: 0;
  }
}

@keyframes ping {
  0% {
    transform: scale(0.55);
    opacity: 0.9;
  }
  100% {
    transform: scale(1.6);
    opacity: 0;
  }
}

@keyframes hue-drift {
  from {
    filter: hue-rotate(0deg);
  }
  to {
    filter: hue-rotate(360deg);
  }
}

@keyframes swatch-lift {
  0%,
  100% {
    transform: translateY(0);
  }
  50% {
    transform: translateY(-5px);
  }
}

@keyframes drop-fall {
  0%,
  100% {
    transform: translateY(0);
    opacity: 0;
  }
  25% {
    opacity: 1;
  }
  70% {
    transform: translateY(26px);
    opacity: 0;
  }
}

@keyframes swing {
  0%,
  100% {
    transform: rotate(-7deg);
  }
  50% {
    transform: rotate(7deg);
  }
}

@keyframes coin-flip {
  0%,
  100% {
    transform: scaleX(1);
  }
  50% {
    transform: scaleX(0.12);
  }
}

@keyframes paper-feed {
  0% {
    transform: scaleY(0.05);
    opacity: 0.4;
  }
  26%,
  84% {
    transform: scaleY(1);
    opacity: 1;
  }
  100% {
    transform: scaleY(0.05);
    opacity: 0.4;
  }
}

@keyframes stamp-pop {
  0% {
    opacity: 0;
    transform: scale(0.4) rotate(-14deg);
  }
  12%,
  62% {
    opacity: 1;
    transform: scale(1) rotate(-14deg);
  }
  100% {
    opacity: 0;
    transform: scale(0.9) rotate(-14deg);
  }
}

@keyframes row-print {
  0%,
  10% {
    opacity: 0;
    transform: scaleX(0.1);
  }
  26%,
  82% {
    opacity: 1;
    transform: none;
  }
  100% {
    opacity: 0;
    transform: scaleX(0.1);
  }
}

@keyframes burst-out {
  0% {
    transform: translate(0, 0) scale(0.4);
    opacity: 1;
  }
  100% {
    transform: translate(var(--bx), var(--by)) scale(0.2);
    opacity: 0;
  }
}

/* Every bit of motion here is decoration. */
@media (prefers-reduced-motion: reduce) {
  .art-svg {
    transform: none;
  }

  .art-shadow,
  .art-orbit,
  .art-mote,
  .art-piece,
  .card--3,
  .card--2,
  .card-front,
  .draw-line,
  .draw-head,
  .tile,
  .deck-card,
  .antenna-tip,
  .eye,
  .gear-ring,
  .pulse-line,
  .core-wave,
  .core-ping,
  .tool-orbit,
  .swatch-fan,
  .swatch,
  .drop,
  .tag,
  .coin,
  .paper,
  .receipt-row,
  .stamp,
  .stamp-tick,
  .burst-dot,
  .burst-ring {
    animation: none !important;
  }

  .draw-line {
    stroke-dashoffset: 0;
  }

  .drop,
  .burst-dot,
  .burst-ring {
    opacity: 0;
  }
}
</style>
