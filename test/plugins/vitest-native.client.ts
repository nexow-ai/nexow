// Vitest twin of app/plugins/native.client.ts — identical except startAppBadgeSync,
// which unions auth-gated unread composables and throws at app init when suite mocks
// are incomplete. useAppBadge.test.ts calls startAppBadgeSync directly.

export default defineNuxtPlugin(() => {
  const { refresh } = useNativeCapabilities()
  const { startWakeLockManager } = useWakeLock()
  const { startNetworkWatch } = useDeviceSensors()
  const { shakeEnabled, shakeSupported, startShakeWatch, stopShakeWatch } = useShakeGesture()
  const { show: showReportBug } = useReportBugModal()

  startWakeLockManager()
  startNetworkWatch()

  watch(shakeEnabled, (on) => {
    if (on && shakeSupported.value) startShakeWatch(showReportBug)
    else stopShakeWatch()
  }, { immediate: true })

  if (window.matchMedia) {
    window.matchMedia('(display-mode: standalone)').addEventListener('change', () => refresh())
  }
})
