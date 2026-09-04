// Wire the "is the user mid-gesture" listeners once, at the app root. The state machine
// and the reasoning live in ~/composables/ui-chrome/useChromeBusy — this is only the
// place that turns it on for the real app (tests drive the composable directly).
import { installChromeBusyListeners } from '~/composables/ui-chrome/useChromeBusy'

export default defineNuxtPlugin(() => {
  if (!import.meta.client) return
  installChromeBusyListeners()
})
