// Start the backend-signal → widget-bus Realtime bridge for the whole app, so a
// signal a deployed backend emits reaches a subscribed widget on any screen. Tied
// to the auth lifecycle: subscribe while signed in, tear down on sign-out.
// Client-only (Realtime + the bus are browser constructs). The file keeps its
// historical name; the bridge itself lives in composables/widgets/useAppSignals.

import { startWhenBooted } from '~/utils/bootDeferred'

export default defineNuxtPlugin(() => {
  // useSupabaseUser() holds JWT claims (id under `sub`, not `id`) — go through the
  // canonical useAuth().userId so the channel is never filtered on
  // `user_id=eq.undefined`.
  const { userId } = useAuth()
  const { start, stop } = useAppSignals()

  // Not at login: the services start once the workspace is up (see startWhenBooted), so
  // their channels and queries do not compete with the cloud pull the splash waits on.
  startWhenBooted(userId, start, stop)
})
