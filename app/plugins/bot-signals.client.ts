// Start the bot → widget-bus Realtime bridge for the whole app (not
// just when the Bots tab is open), so a signal reaches a subscribed widget on
// any screen. Tied to the auth lifecycle: subscribe while signed in, tear down on
// sign-out. Client-only (Realtime + the bus are browser constructs).

export default defineNuxtPlugin(() => {
  const user = useSupabaseUser()
  const { start, stop } = useBotSignals()

  watch(
    user,
    (u) => {
      if (u) start(u.id)
      else stop()
    },
    { immediate: true }
  )
})
