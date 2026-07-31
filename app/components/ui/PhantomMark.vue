<script setup lang="ts">
// Phantom's ghost, for every control that opens Phantom.
//
// "Connect Phantom" next to a generic chain-link icon is a button people have to
// read to understand. With the ghost on it, it is the button they were already
// looking for — which matters most on the two surfaces where a wallet is a
// prerequisite rather than a feature: pricing something you publish, and paying.
//
// The same glyph as app/assets/connections/logos/phantom, inlined so it can be sized
// and recoloured per call site (the connections catalogue loads its copy through a
// glob, which is the wrong shape for a button icon).
const props = withDefaults(defineProps<{
  size?: number
  /** Paint with currentColor — for a button whose own colour should win, or a
   *  disabled state where the brand purple would look active. */
  mono?: boolean
}>(), { size: 14, mono: false })

/** Phantom's brand purple. Legible on both themes, which is why the mark is used
 *  bare rather than on its purple tile. */
const PHANTOM_PURPLE = '#AB9FF2'
</script>

<template>
  <svg
    :width="props.size"
    :height="props.size"
    viewBox="0 0 512 512"
    fill="none"
    class="shrink-0"
    aria-hidden="true"
    focusable="false"
  >
    <path
      d="M9 402.313C9 458.146 37.7123 471 67.5731 471C130.74 471 178.211 413.56 206.541 368.171C203.095 378.212 201.181 388.254 201.181 397.895C201.181 424.405 215.729 443.284 244.441 443.284C283.872 443.284 325.984 407.133 347.805 368.171C346.274 373.794 345.508 379.016 345.508 383.836C345.508 402.313 355.462 413.962 375.752 413.962C439.684 413.962 504 295.467 504 191.834C504 111.097 464.951 40 366.947 40C194.673 40 9 260.119 9 402.313ZM307.608 182.997C307.608 162.913 318.327 148.855 334.023 148.855C349.336 148.855 360.056 162.913 360.056 182.997C360.056 203.081 349.336 217.541 334.023 217.541C318.327 217.541 307.608 203.081 307.608 182.997ZM389.534 182.997C389.534 162.913 400.253 148.855 415.949 148.855C431.262 148.855 441.981 162.913 441.981 182.997C441.981 203.081 431.262 217.541 415.949 217.541C400.253 217.541 389.534 203.081 389.534 182.997Z"
      :fill="props.mono ? 'currentColor' : PHANTOM_PURPLE"
    />
  </svg>
</template>
