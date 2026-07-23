// Track the account's background widget builds for the whole app (not just while a
// prompt panel is open), so a widget box on any screen can show "building in the
// background" and settle the moment the detached job lands. Tied to the auth
// lifecycle like bot-signals: subscribe while signed in, tear down on sign-out.

export default defineNuxtPlugin(() => {
  // useSupabaseUser() holds JWT claims (id under `sub`, not `id`) — go through the
  // canonical useAuth().userId so a truthy-but-unhydrated user never queries with
  // `user_id=eq.undefined`.
  const { userId } = useAuth()
  const { start, stop } = useWidgetBuildJobs()

  watch(
    userId,
    (id) => {
      if (id) start(id)
      else stop()
    },
    { immediate: true }
  )
})
