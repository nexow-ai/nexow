<template>
  <!-- The dialogs and overlays the panels hand their requests to. They are hoisted
       out of the panels (a panel is one of many surfaces that can ask, and a request
       has to outlive the surface that made it), so whatever hosts panels — the
       canvas (AppWorkspace) or a panel's page in the app shell (ShellPanelPage) —
       mounts this once. One list, so the two cannot drift: a host added here works
       on both.

       The share dialog for widgets, screens and workspaces. -->
  <MarketplaceShareHost />

  <!-- "Send privately": a widget to one person, as a DM. Lazy and gated on a
       request, so its chunk loads on first use. -->
  <LazyShareSendWidgetPrivatelyModal v-if="sendPrivatelyTarget" />

  <!-- "Install as app": same hoisting, and the same reason its chunk waits for first use. -->
  <LazyWidgetsInstallSheet v-if="widgetInstallTarget" />

  <!-- A widget's phone home screen widget, previewed (widget menu → Share). -->
  <NativeHomeWidgetModal />

  <!-- One listing as its own page (`/?market=<asset-id>`, or a card opened in the
       Marketplace): it opens over whatever is showing, panel or page. -->
  <MarketplaceAssetPage />

  <!-- The seller terms, signed once with the wallet that will be paid. Several
       surfaces open it, and it has to outlive the dialog that did. -->
  <MarketplaceSellerSetupModal />
</template>

<script setup lang="ts">
const { target: sendPrivatelyTarget } = sendPrivatelyState()
const { target: widgetInstallTarget } = useWidgetInstall()
</script>
