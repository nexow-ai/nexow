<script setup lang="ts">
// Side panels mounted once; push vs overlay is a CSS positioning change only so
// toggling overlay never tears down heavy panel trees (Agents/Bots graphs, etc.).
defineProps<{
  overlay: boolean
}>()
</script>

<template>
  <div
    class="chrome-panel-stack flex shrink-0 transition-[top,box-shadow] duration-200 ease-out"
    :class="overlay
      ? 'chrome-panel-stack--overlay fixed top-7 bottom-0 right-0 z-40 h-auto'
      : 'relative h-full'"
  >
    <ConnectionsPanel />
    <LibraryPanel />
    <BotsPanel />
    <ThemesPanel />
    <CopilotPanel />
    <AgentsPanel />
    <AccountPanel />
    <CommunityPanel />
    <SettingsPanel />
  </div>
</template>
