<script setup lang="ts">
// Stroke shell for panel sub-tabs — the accent-dodge outline (top/sides + bottom
// fillets) lives on the shell; clip stays on an inner stroke layer so the fillet
// pseudos can extend outside without being clipped.
defineProps<{ active?: boolean }>()
</script>

<template>
  <span
    class="chrome-tab-sub-shell"
    :class="active ? 'chrome-tab-sub-shell--active' : ''"
  >
    <span v-if="active" class="chrome-tab-sub-stroke">
      <slot />
    </span>
    <slot v-else />
  </span>
</template>
