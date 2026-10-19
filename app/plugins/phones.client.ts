// Mirror the account's phones for the whole app (not just while one is on
// screen), so a phone's state and inbox stream in wherever its widget is, and the
// create form knows how many phones the account already keeps. Same lifecycle as
// copilot-runs: subscribe once the workspace is up, tear down on sign-out.

import { startWhenBooted } from '~/utils/bootDeferred'

export default defineNuxtPlugin(() => {
  const { userId } = useAuth()
  const { start, stop } = usePhones()
  startWhenBooted(userId, start, stop)
})
