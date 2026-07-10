// Start the cross-device sync Realtime bridge for the whole app so a peer device's
// push nudges this one ("Live after Save") no matter which panel is open. Tied to the
// auth lifecycle: subscribe while signed in, tear down on sign-out. Client-only
// (Realtime is a browser construct). Mirrors plugins/bot-signals.client.ts.

export default defineNuxtPlugin(() => {
  const user = useSupabaseUser()
  const { start, stop } = useSyncRealtime()

  watch(
    user,
    (u) => {
      if (u) start(u.id)
      else stop()
    },
    { immediate: true }
  )
})
