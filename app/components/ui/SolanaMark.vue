<script setup lang="ts">
// Solana's logomark — the three slanted bars, in the official gradient.
//
// The marketplace settles in USDC on Solana, and until now said so only in words:
// a "solana" label under the price and the word USDC in a few hints. A chain is a
// brand people recognise before they read, and a payment surface that names one
// without showing it reads as generic — the mark is what makes "this is real money
// on a real chain" land at a glance.
//
// Drawn inline rather than loaded as an asset so it can be sized and recoloured at
// the call site, and so it costs no request on a dialog that is already fetching a
// quote. Paths and gradient stops are the official brand-kit ones, with the source's
// y-flip transform folded into the coordinates.
//
// Gradient ids are per-instance (useId): several marks share a page, and a duplicate
// id makes every later one paint with the first one's fill.
const props = withDefaults(defineProps<{
  /** Edge width in px. The mark is wider than it is tall (398×312). */
  size?: number
  /** Paint with currentColor instead of the gradient — for a dense row where a
   *  three-stop gradient at 12px is noise rather than brand. */
  mono?: boolean
}>(), { size: 14, mono: false })

const uid = useId()
const id = (suffix: string) => `sol-${uid}-${suffix}`

/** The bars, top to bottom, each with its own gradient sweep. */
const BARS = [
  {
    key: 'top',
    d: 'M64.6 3.8C67.1 1.4 70.4 0 73.8 0h317.4c5.8 0 8.7 7 4.6 11.1l-62.7 62.7c-2.4 2.4-5.7 3.8-9.2 3.8H6.5c-5.8 0-8.7-7-4.6-11.1L64.6 3.8z',
    from: [264.8291, -87.6014],
    to: [45.163, 333.1475]
  },
  {
    key: 'middle',
    d: 'M333.1 120.1c-2.4-2.4-5.7-3.8-9.2-3.8H6.5c-5.8 0-8.7 7-4.6 11.1l62.7 62.7c2.4 2.4 5.7 3.8 9.2 3.8h317.4c5.8 0 8.7-7 4.6-11.1l-62.7-62.7z',
    from: [312.5484, -62.688],
    to: [92.8822, 358.0611]
  },
  {
    key: 'bottom',
    d: 'M64.6 237.9c2.4-2.4 5.7-3.8 9.2-3.8h317.4c5.8 0 8.7 7 4.6 11.1l-62.7 62.7c-2.4 2.4-5.7 3.8-9.2 3.8H6.5c-5.8 0-8.7-7-4.6-11.1l62.7-62.7z',
    from: [360.8791, -37.4553],
    to: [141.213, 383.2936]
  }
] as const

const height = computed(() => Math.round((props.size * 311.7) / 397.7))
</script>

<template>
  <svg
    :width="props.size"
    :height="height"
    viewBox="0 0 397.7 311.7"
    fill="none"
    class="shrink-0"
    aria-hidden="true"
    focusable="false"
  >
    <defs v-if="!props.mono">
      <linearGradient
        v-for="bar in BARS"
        :id="id(bar.key)"
        :key="bar.key"
        gradientUnits="userSpaceOnUse"
        :x1="bar.from[0]"
        :y1="bar.from[1]"
        :x2="bar.to[0]"
        :y2="bar.to[1]"
      >
        <stop offset="0" stop-color="#00FFA3" />
        <stop offset="1" stop-color="#DC1FFF" />
      </linearGradient>
    </defs>
    <path
      v-for="bar in BARS"
      :key="bar.key"
      :d="bar.d"
      :fill="props.mono ? 'currentColor' : `url(#${id(bar.key)})`"
    />
  </svg>
</template>
