<script setup lang="ts">
// Card art per proposal kind: a quiet line drawing in the kind's tone, tucked into a
// card's top-right corner and faded toward the text, so a ballot's kind reads at a
// glance before its title does. Purely decorative (aria-hidden); it inherits
// --dao-tone from the card.
defineProps<{ kind: string }>()
</script>

<template>
  <svg class="dao-kind-art" viewBox="0 0 140 90" fill="none" aria-hidden="true">
    <!-- Roadmap: a winding route with milestones and a flag at the end. -->
    <g v-if="kind === 'roadmap'" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">
      <path d="M10 78 C 40 78, 34 52, 62 52 S 92 26, 120 26" stroke-width="2.2" stroke-dasharray="1 6" />
      <circle cx="10" cy="78" r="4" stroke-width="2" />
      <circle cx="62" cy="52" r="5" stroke-width="2" fill="currentColor" fill-opacity="0.18" />
      <path d="M120 26 V 6 L 134 11 L 120 16" stroke-width="2" fill="currentColor" fill-opacity="0.25" />
    </g>

    <!-- Grant: a stack of coins with a spark. -->
    <g v-else-if="kind === 'grant'" stroke="currentColor" stroke-width="2">
      <ellipse cx="88" cy="70" rx="26" ry="8" fill="currentColor" fill-opacity="0.1" />
      <path d="M62 70 v-10 M114 70 v-10" />
      <ellipse cx="88" cy="60" rx="26" ry="8" fill="currentColor" fill-opacity="0.14" />
      <path d="M62 60 v-10 M114 60 v-10" />
      <ellipse cx="88" cy="50" rx="26" ry="8" fill="currentColor" fill-opacity="0.2" />
      <path d="M88 46.5 v7 M84.5 50 h7" stroke-linecap="round" />
      <path d="M122 14 l3 7 7 3 -7 3 -3 7 -3 -7 -7 -3 7 -3z" fill="currentColor" fill-opacity="0.3" stroke-linejoin="round" />
    </g>

    <!-- Bounty: a target, hit. -->
    <g v-else-if="kind === 'bounty'" stroke="currentColor" stroke-width="2">
      <circle cx="98" cy="46" r="34" stroke-opacity="0.55" />
      <circle cx="98" cy="46" r="22" fill="currentColor" fill-opacity="0.08" />
      <circle cx="98" cy="46" r="10" fill="currentColor" fill-opacity="0.22" />
      <path d="M98 46 L 60 14" stroke-linecap="round" />
      <path d="M60 14 l-2 -9 M60 14 l-9 -1" stroke-linecap="round" />
    </g>

    <!-- Revenue share: a pie, a slice pulled out. -->
    <g v-else-if="kind === 'revenue_share'" stroke="currentColor" stroke-width="2" stroke-linejoin="round">
      <path d="M92 48 V 16 A 32 32 0 1 1 64.3 64 Z" fill="currentColor" fill-opacity="0.1" />
      <path d="M98 42 L 124.7 26 A 32 32 0 0 1 126 58 Z" fill="currentColor" fill-opacity="0.28" />
      <path d="M86 42 L 58.3 58 A 32 32 0 0 1 86 10 Z" fill="currentColor" fill-opacity="0.16" />
    </g>

    <!-- Payout: a banknote, on its way. -->
    <g v-else stroke="currentColor" stroke-width="2" stroke-linejoin="round">
      <rect x="58" y="24" width="72" height="42" rx="6" fill="currentColor" fill-opacity="0.12" transform="rotate(-8 94 45)" />
      <circle cx="94" cy="45" r="9" transform="rotate(-8 94 45)" />
      <path d="M34 40 h14 M26 50 h22 M38 60 h10" stroke-linecap="round" stroke-opacity="0.6" />
    </g>
  </svg>
</template>

<style scoped>
.dao-kind-art {
  position: absolute;
  top: -2px;
  right: -6px;
  width: 124px;
  height: auto;
  color: var(--dao-tone);
  opacity: 0.22;
  pointer-events: none;
  /* Fades toward the text on the left AND below the header row, so it never sits
     behind a title. */
  -webkit-mask-image: linear-gradient(105deg, transparent 8%, #000 62%), linear-gradient(180deg, #000 30%, transparent 72%);
  -webkit-mask-composite: source-in;
  mask-image: linear-gradient(105deg, transparent 8%, #000 62%), linear-gradient(180deg, #000 30%, transparent 72%);
  mask-composite: intersect;
}

.dark .dao-kind-art {
  opacity: 0.3;
}
</style>
