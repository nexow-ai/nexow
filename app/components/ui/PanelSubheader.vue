<script setup lang="ts">
// Shared sub-header row under `.chrome-panel-header` — the tab strip container.
// Use `UiPanelTabs` for the standard icon/label tab row; this wrapper is for
// custom sub-header content (e.g. the Agents agent picker).
</script>

<template>
  <div class="chrome-panel-subheader">
    <slot />
  </div>
</template>
