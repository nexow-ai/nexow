// Keep the account's bot fleet live for the whole app, not just while the Bots panel
// is mounted — a bot's run bookkeeping (state, last_status, next_run_at) is advanced
// by the server executor, and its config by the account's other devices, so the list
// is stale the moment it is read. Tied to the auth lifecycle like bot-signals /
// agent-deployments: subscribe while signed in, tear down on sign-out.
//
// Subscribing app-wide costs one channel, not one query: the feed only re-reads the
// fleet once something has actually loaded it (see scheduleReload).

import { startWhenBooted } from '~/utils/bootDeferred'

export default defineNuxtPlugin(() => {
  // useSupabaseUser() holds JWT claims (id under `sub`, not `id`) — go through the
  // canonical useAuth().userId so the channel is never filtered on
  // `user_id=eq.undefined`.
  const { userId } = useAuth()
  const { start, stop } = useBots()

  // Not at login: the services start once the workspace is up (see startWhenBooted), so
  // their channels and queries do not compete with the cloud pull the splash waits on.
  startWhenBooted(userId, start, stop)
})
