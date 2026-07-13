<script setup lang="ts">
// Apply the saved theme before either the workspace or public profile route paints.
useAppearance()

const toaster = { position: 'bottom-left' as const }
</script>

<template>
  <NuxtPwaManifest />
  <UApp :toaster="toaster">
    <NuxtPage />
    <CopilotTransferFly />
    <WidgetsGhostFly />
    <HeaderScreenCaptureCropOverlay />
    <UiReportBugModal />
    <ClientOnly>
      <AccountSyncEstablishModal />
      <AccountSyncMergeSheet />
    </ClientOnly>
  </UApp>
</template>
