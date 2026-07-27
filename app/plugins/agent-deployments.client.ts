// Track the account's agent deployments for the whole app, so the Agents panel
// shows live deploy status (and other devices see a deploy/pause the moment it
// happens). Tied to the auth lifecycle like bot-signals / widget-build-jobs:
// subscribe while signed in, tear down on sign-out.

export default defineNuxtPlugin(() => {
  // useSupabaseUser() holds JWT claims (id under `sub`, not `id`) — go through the
  // canonical useAuth().userId so a truthy-but-unhydrated user never queries with
  // `user_id=eq.undefined`.
  const { userId } = useAuth()
  const { start, stop } = useAgentDeployments()

  watch(
    userId,
    (id) => {
      if (id) start(id)
      else stop()
    },
    { immediate: true }
  )
})
