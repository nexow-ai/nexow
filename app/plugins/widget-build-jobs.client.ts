// Track the account's background widget builds for the whole app (not just while a
// prompt panel is open), so a widget box on any screen can show "building in the
// background" and settle the moment the detached job lands. Tied to the auth
// lifecycle like bot-signals: subscribe while signed in, tear down on sign-out.

export default defineNuxtPlugin(() => {
  const user = useSupabaseUser()
  const { start, stop } = useWidgetBuildJobs()

  watch(
    user,
    (u) => {
      if (u) start(u.id)
      else stop()
    },
    { immediate: true }
  )
})
