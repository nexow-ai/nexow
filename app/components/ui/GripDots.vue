<script setup lang="ts">
// A compact 2×2 dot grip — the same visual language as PanelResizeHandle's
// grip-vertical icon, but sized for tight chrome (toolbar tray edges, etc.).
defineProps<{ active?: boolean }>()
</script>

<template>
  <span
    class="inline-grid shrink-0 grid-cols-2 gap-[2px] text-dimmed transition-colors"
    :class="active ? 'text-default' : 'group-hover/grip:text-muted'"
    aria-hidden="true"
  >
    <span v-for="n in 4" :key="n" class="size-[2.5px] rounded-full bg-current" />
  </span>
</template>
