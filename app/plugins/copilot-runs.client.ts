// Track the account's durable Copilot runs for the whole app (not just while the
// panel is open), so a conversation started on another device shows live, the
// header pulse knows a turn is in flight, and a trade confirmation parked by a
// background run reaches whichever device is awake. Tied to the auth lifecycle like
// widget-build-jobs: subscribe while signed in, tear down on sign-out.

import { startWhenBooted } from '~/utils/bootDeferred'

export default defineNuxtPlugin(() => {
  const { userId } = useAuth()
  const { start, stop } = useCopilotRuns()

  // Not at login: the services start once the workspace is up (see startWhenBooted), so
  // their channels and queries do not compete with the cloud pull the splash waits on.
  startWhenBooted(userId, start, stop)
})
