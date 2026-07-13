<script setup lang="ts">
// Side panels mounted once; push vs overlay is a CSS positioning change only so
// toggling overlay never tears down heavy panel trees (Agents/Bots graphs, etc.).
defineProps<{
  overlay: boolean
}>()

const { openPanelsWidth } = usePanelBehavior()
</script>

<template>
  <div
    class="flex shrink-0 transition-[top,box-shadow] duration-200 ease-out"
    :class="[
      overlay
        ? 'fixed top-9 bottom-0 right-0 z-40 h-auto'
        : 'relative h-full',
      openPanelsWidth > 0 ? 'border-l border-default' : ''
    ]"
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
