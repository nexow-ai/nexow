<script setup lang="ts">
// Side panels mounted once; push vs overlay is a CSS positioning change only so
// toggling overlay never tears down heavy panel trees (Agents/Bots graphs, etc.).
// DOM order matches PANEL_ACTIONS in usePanels.ts (strip left → right).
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
    <AccountPanel />
    <CommunityPanel />
    <MarketplacePanel />
    <CopilotPanel />
    <LibraryPanel />
    <BotsPanel />
    <AgentsPanel />
    <ConnectionsPanel />
    <ThemesPanel />
    <SettingsPanel />
  </div>
</template>
