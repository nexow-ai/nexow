<script setup lang="ts">
// The builder's "working" indicator: the Nexow mark breathing softly inside a thin
// orbiting ring — the brand doing the work, not a borrowed spinner. Static under
// prefers-reduced-motion (the CSS drops both animations).
withDefaults(defineProps<{ size?: 'xs' | 'sm' }>(), { size: 'sm' })
</script>

<template>
  <span class="wc-mark" :class="`wc-mark--${size}`" aria-hidden="true">
    <span class="wc-mark-ring" />
    <UiNexowMarkIcon :size-class="size === 'xs' ? 'size-2.5' : 'size-3.5'" class="wc-mark-icon" />
  </span>
</template>
