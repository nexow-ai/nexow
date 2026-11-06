import { isWidgetAppRoute } from '~/widgets/pwa/contract'
// Boot the ambient half of the native layer — the parts that run for the whole
// session rather than being called from a component.
//
// Four managers, each idempotent and each a no-op where its capability is
// missing:
//
//   wake lock   — hold the screen awake while the user's preference says so, and
//                 re-acquire it after every visibility change (the browser drops
//                 the sentinel every time the tab hides)
//   app badge   — mirror the in-app unread counts onto the installed icon
//   network     — track online/offline and the metered-connection hint
//   shake       — open the bug report form when the phone is shaken
//
// Deliberately NOT here: anything needing a user gesture or a permission prompt
// (push subscribe, motion permission on iOS, idle detection). Those are buttons
// in Settings → Device, because a permission dialog on page load is how a
// browser teaches a user to press "Block".

export default defineNuxtPlugin(() => {
  const { refresh } = useNativeCapabilities()
  const { startWakeLockManager } = useWakeLock()
  const { startAppBadgeSync } = useAppBadge()
  const { startNetworkWatch } = useDeviceSensors()
  const { shakeEnabled, shakeSupported, startShakeWatch, stopShakeWatch } = useShakeGesture()
  const { show: showReportBug } = useReportBugModal()

  // An installed widget is its own app: Nexow's unread count doesn't belong on its icon, and
  // the bug-report modal a shake opens isn't mounted on its route.
  const isWidgetApp = isWidgetAppRoute(window.location.pathname)

  startWakeLockManager()
  if (!isWidgetApp) startAppBadgeSync()
  startNetworkWatch()

  // Shake is opt-in AND revocable mid-session, so it follows the preference
  // rather than being started once. The iOS permission was already granted when
  // the user flipped the switch (that tap was the required gesture).
  watch(shakeEnabled, (on) => {
    if (on && shakeSupported.value && !isWidgetApp) startShakeWatch(showReportBug)
    else stopShakeWatch()
  }, { immediate: true })

  // Installing the app changes the answers: on iOS, push and badging only exist
  // once it's on the home screen. Re-probe when the display mode flips so the
  // Device tab stops saying "not supported" the moment it becomes untrue.
  if (window.matchMedia) {
    window.matchMedia('(display-mode: standalone)').addEventListener('change', () => refresh())
  }
})
