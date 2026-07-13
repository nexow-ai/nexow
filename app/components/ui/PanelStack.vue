<script setup lang="ts">
// Side panels mounted once; push vs overlay is a CSS positioning change only so
// toggling overlay never tears down heavy panel trees (Agents/Bots graphs, etc.).
// DOM order follows PANEL_ACTIONS (strip left → right).
defineProps<{
  overlay: boolean
}>()

const panelStackOrder = PANEL_ACTIONS.map(a => a.id)
</script>

<template>
  <div
    class="chrome-panel-stack flex shrink-0 transition-[top,box-shadow] duration-200 ease-out"
    :class="overlay
      ? 'chrome-panel-stack--overlay fixed top-7 bottom-0 right-0 z-40 h-auto'
      : 'relative h-full'"
  >
    <component
      :is="PANEL_STACK[id]"
      v-for="id in panelStackOrder"
      :key="id"
    />
  </div>
</template>
