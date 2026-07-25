// Start the bot → widget-bus Realtime bridge for the whole app (not
// just when the Bots tab is open), so a signal reaches a subscribed widget on
// any screen. Tied to the auth lifecycle: subscribe while signed in, tear down on
// sign-out. Client-only (Realtime + the bus are browser constructs).

export default defineNuxtPlugin(() => {
  // useSupabaseUser() holds JWT claims (id under `sub`, not `id`) — go through the
  // canonical useAuth().userId so the channel is never filtered on
  // `user_id=eq.undefined`.
  const { userId } = useAuth()
  const { start, stop } = useBotSignals()

  watch(
    userId,
    (id) => {
      if (id) start(id)
      else stop()
    },
    { immediate: true }
  )
})
