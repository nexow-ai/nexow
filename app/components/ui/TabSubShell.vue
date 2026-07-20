<script setup lang="ts">
// Stroke shell for panel sub-tabs — the accent-dodge outline (top/sides + bottom
// fillets) lives on the shell; clip stays on an empty stroke layer so the fillet
// pseudos can extend outside without being clipped. Content is a sibling of the
// stroke (not inside it) so clip-path never crops the tab icon/label.
defineProps<{ active?: boolean }>()
</script>

<template>
  <span
    class="chrome-tab-sub-shell"
    :class="active ? 'chrome-tab-sub-shell--active' : ''"
  >
    <span
      v-if="active"
      class="chrome-tab-sub-stroke"
      aria-hidden="true"
    />
    <slot />
  </span>
</template>
