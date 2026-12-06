<script setup lang="ts">
import { isWidgetAppRoute } from '~/widgets/pwa/boot'

// Apply the saved theme before either the workspace or public profile route paints.
useAppearance()

// App-wide page zoom (Settings → General / Ctrl±): apply before paint so a
// saved 110%/90% does not flash at 100% on the first frame.
useUiZoom()

// Keep the installed-PWA title bar / mobile address bar on the app's own surface
// color instead of a fixed brand tint. Must come after useAppearance(): that call
// injects the theme, and this one samples the surface it produced.
useBrowserThemeColor()

// Host the panel-behavior coordinator here, at the never-unmounting app root, so its
// once-wired watches (single-panel switcher, overflow eviction, auto-overlay) stay live
// for the whole session. AppWorkspace also calls usePanelBehavior for its own layout
// reads, but it's a route+boot-gated page (pages/index.vue, v-if bootState==='ready') that
// unmounts on navigation and account switches — if it were the first caller, the module's
// wiring guards would tear the switcher watch down and never re-arm it, silently breaking
// "one panel at a time" after the first profile visit or account switch.
usePanelBehavior()

// Arm App Lock before anything under it paints: the synchronous localStorage
// hint puts the glass up on the very first client render of a locked device.
useAppLock().initAppLock()

const route = useRoute()
const isEmbedRoute = computed(() => route.path.startsWith('/embed/'))
// The OAuth consent step of a connected app (Claude) is a bare page too: no dock,
// no panels, only the auth modal it needs to sign in or clear 2FA.
const isWidgetApp = computed(() => isWidgetAppRoute(route.path) || route.path === '/docs/oauth/consent')
const toaster = { position: 'bottom-left' as const }
// The canvas's header can sit on the bottom edge (theme layout); toasts move up
// out of its way there rather than stacking on the bar.
const { headerBottom } = useChromeLayout()
const mainToaster = computed(() => ({
  position: route.path === '/' && headerBottom.value ? 'top-left' as const : 'bottom-left' as const
}))
</script>

<template>
  <NuxtPwaManifest v-if="!isEmbedRoute && !isWidgetApp" />
  <UApp v-if="isWidgetApp" :toaster="toaster">
    <NuxtPage />
    <AccountAuthModal />
    <WidgetsOrderConfirmHost />
    <AccountAppLockOverlay />
    <ShellCookieConsent />
  </UApp>
  <UApp v-else-if="isEmbedRoute" :toaster="toaster">
    <NuxtPage />
  </UApp>
  <UApp v-else :toaster="mainToaster">
    <!-- First tab stop: jumps past the header/toolbar to the screen's widgets. -->
    <UiSkipToCanvas />
    <NuxtPage />
    <!-- Host-side consent gate for the consequential things untrusted widget
         code can ask for — broker orders, joining a public widget's live room,
         revealing a wallet address, approving a transfer (SCALABILITY_BACKLOG
         #6). It lives at the app root, not in the workspace: sandboxed widget
         runtimes also render on public post and profile routes, and a request
         raised where nothing can display it would leave the widget awaiting an
         answer forever. Renders in host chrome, never inside an iframe. -->
    <WidgetsOrderConfirmHost />
    <ShellDock />
    <!-- DM calls: incoming rings + the floating call panel. At the root so a call
         survives navigation and the Messages surface unmounting. -->
    <AccountCallHost />
    <CommunityProfileNavigationOverlay />
    <CopilotTransferFly />
    <WidgetsGhostFly />
    <WidgetsSiteLaunchFly />
    <HeaderScreenCaptureCropOverlay />
    <!-- Recording controls live at the app root, not in the toolbar: the toolbar
         tray is hideable and undockable, and a user who hid the capture button
         mid-recording would otherwise have no way to stop. -->
    <HeaderScreenRecorderHud />
    <HeaderScreenRecorderReview />
    <ShellReportBugModal />
    <TipsDeactivateModal />
    <AccountBadgeModal />
    <AccountAppLockOverlay />
    <!-- First-run cookie consent. The auth wall waits on it before opening the
         sign-in modal, so it must render wherever the wall can. -->
    <ShellCookieConsent />
  </UApp>
</template>
