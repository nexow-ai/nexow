// Service-worker updates, applied without a reinstall.
//
// With pwa.registerType 'prompt' (nuxt.config.ts) an updated worker installs and then
// WAITS until a page tells it to take over. An installed PWA is almost never closed for
// real — the OS suspends it — so a worker left waiting never activates and the app stays
// on the old build until it is reinstalled. This plugin is the trigger:
//   * a check for a new build whenever the app comes back to the foreground: a resumed
//     PWA does not navigate, so the browser's own check never runs, and the hourly timer
//     (client.periodicSyncForUpdates) is frozen along with the page;
//   * once a build is downloaded, a "Restart now" notice — and, if that is ignored, the
//     update is applied the next time the app is hidden, so the reload happens while
//     nobody is looking instead of autoUpdate's reload mid-session (the "app loads
//     twice" bug). Dashboards flush on hide (useDashboards) and panel state lives in the
//     URL, so it comes back to the same view. A screen recording or a widget build in flight
//     holds it.
//   * on the sign-in wall there is no Copilot turn to protect, and the AuthModal sits at
//     z-130 above the toaster — so a waiting build is applied immediately there instead
//     of relying on a toast the user cannot see (#200).
//
// $pwa is read on app:mounted, not at setup: @vite-pwa/nuxt's plugin is enforce 'post',
// so it runs AFTER this one and $pwa does not exist yet at setup time. Reading it there
// is how this plugin used to bail out on every boot and never offer an update at all.
import type { NuxtApp } from '#app'
import { notify } from '~/utils/notify'
import { bootState } from '~/composables/account/useAppBoot'
import { isScreenRecorderIdle } from '~/composables/ui-chrome/useScreenRecorder'
import { isWidgetGenerationIdle, onWidgetGenerationsIdle } from '~/composables/codegen/useWidgetGeneration'
import { isEmbeddedWidgetPath } from '~/widgets/pwa/embedBoundary'

const BUILD_SETTLE_MS = 10_000

export default defineNuxtPlugin((nuxtApp) => {
  if (isEmbeddedWidgetPath(window.location.pathname)) return
  nuxtApp.hook('app:mounted', () => {
    // The setup argument is typed without plugin injections; $pwa is one.
    const { $pwa } = nuxtApp as NuxtApp
    if (!$pwa) return // PWA module inactive (dev with devOptions.enabled false)

    const applyNow = () => {
      void $pwa.updateServiceWorker(true)
    }

    const applyIfAway = () => {
      if ($pwa.needRefresh && document.visibilityState === 'hidden' && isScreenRecorderIdle() && isWidgetGenerationIdle()) {
        applyNow()
      }
    }
    // A widget build streaming in this tab holds it too: the reload cut the stream, the turn
    // never got its ack and the build looked dead. Applied a little after the last build
    // settles, so the turn's ack and save land first.
    onWidgetGenerationsIdle(() => setTimeout(applyIfAway, BUILD_SETTLE_MS))

    // Signed-out wall: no session work to protect, and the toast is covered by the modal.
    const applyIfWall = () => {
      if ($pwa.needRefresh && bootState() === 'wall') applyNow()
    }

    // The browser just checked on this launch's navigation; each check after that
    // refetches sw.js, so tab-switching does not need one every time.
    let lastCheck = Date.now()
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') return applyIfAway()
      if (Date.now() - lastCheck < 5 * 60 * 1000) return
      lastCheck = Date.now()
      void $pwa.getSWRegistration()?.update().catch(() => {})
    })

    watch(
      () => $pwa.needRefresh,
      (needsRefresh) => {
        if (!needsRefresh) return
        if (bootState() === 'wall') {
          applyNow()
          return
        }
        notify({
          level: 'info',
          title: 'Update ready',
          description: 'A new version of Nexow has been downloaded. It installs the next time you leave the app.',
          kind: 'system',
          source: 'app',
          record: false,
          duration: 0, // must stay up until acted on — an update should not vanish unread
          actions: [
            {
              label: 'Restart now',
              onClick: applyNow
            }
          ]
        })
        applyIfAway() // downloaded while the app was already in the background
      },
      { immediate: true }
    )

    // needRefresh may already be true before boot settles on 'wall'.
    watch(() => bootState(), applyIfWall)
  })
})
