<script setup lang="ts">
// Side panels mounted once; push vs overlay is a CSS positioning change only so
// toggling overlay never tears down heavy panel trees (Agents/Bots graphs, etc.).
// DOM order matches PANEL_ACTIONS in usePanels.ts (strip left → right).
defineProps<{
  overlay: boolean
}>()
</script>

<template>
  <!-- z-[70]: above the header (z-50), bottom dock (z-35) and toolbar dock
       (z-30) in both push and overlay, so their glows never paint over panel
       chrome. The chrome accent (z-80) sits above the stack on purpose: its
       comet continues across the panels' borders (left edge + title-bar rule)
       while the static rule still stops at the app column. -->
  <div
    class="chrome-panel-stack flex shrink-0 transition-[top,box-shadow] duration-200 ease-out"
    :class="overlay
      ? 'chrome-panel-stack--overlay fixed top-(--nexow-chrome-bar-size) bottom-0 right-0 z-[70] h-auto'
      : 'relative z-[70] h-full'"
  >
    <!-- Same order as PANEL_ACTIONS (strip left → right). -->
    <LibraryPanel />
    <BotsPanel />
    <AgentsPanel />
    <CopilotPanel />
    <AccountPanel />
    <CommunityPanel />
    <MarketplacePanel />
    <ConnectionsPanel />
    <ThemesPanel />
    <SettingsPanel />
  </div>
</template>
