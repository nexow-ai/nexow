// Client-side auth lifecycle glue.
//
// The @nuxtjs/supabase module gives us a reactive useSupabaseUser(); this plugin
// reacts to the sign-in / sign-out transitions to (a) load the profile row,
// (b) drive cloud sync (reconcile on sign-in, stop on sign-out), and (c) handle
// the password-recovery deep link.
//
// Recovery: resetPasswordForEmail sends the user back to `/?mode=reset&code=…`.
// With PKCE the code exchange fires SIGNED_IN (not PASSWORD_RECOVERY), so we can't
// rely on that event alone — we read the ?mode=reset marker at boot and open the
// "set new password" step once the session lands, then strip it from the URL. We
// still also listen for PASSWORD_RECOVERY to cover the implicit/hash flow.

export default defineNuxtPlugin(() => {
  const client = useSupabaseClient()
  const user = useSupabaseUser()
  const { loadProfile, profile } = useAuth()
  const { openAuth } = useAuthModal()
  const sync = useSync()
  const aiProvider = useAiProviderPrompt()

  // Capture the recovery marker before anything rewrites the URL.
  const wantsReset =
    import.meta.client && new URLSearchParams(window.location.search).get('mode') === 'reset'

  watch(
    user,
    (u, prev) => {
      if (u && !prev) {
        // Signed in (fresh login, OAuth/email callback, or restored session).
        void loadProfile().then(() => {
          // Gate: an account with no @handle yet (e.g. a Google sign-up, which
          // never runs the sign-up form) must claim one before continuing. Skip
          // during password recovery — that flow owns the modal.
          if (!wantsReset && profile.value && !profile.value.username) {
            openAuth('claim-username')
          }
        })
        if (wantsReset) {
          openAuth('set-password')
          cleanUrl()
        } else {
          void sync.onSignIn()
          aiProvider.queueOnSignIn()
        }
      } else if (!u && prev) {
        // Signed out.
        sync.onSignOut()
      }
    },
    { immediate: true }
  )

  // Belt-and-suspenders for the implicit/hash flow, which does emit
  // PASSWORD_RECOVERY. Do NOT await a supabase call synchronously in this
  // callback — it holds an internal navigator lock and will deadlock; defer.
  const { data: sub } = client.auth.onAuthStateChange((event) => {
    if (event === 'PASSWORD_RECOVERY') {
      queueMicrotask(() => openAuth('set-password'))
    }
  })
  if (import.meta.hot) {
    import.meta.hot.dispose(() => sub.subscription.unsubscribe())
  }
})

/** Strip the recovery marker (and any leftover ?code) without a navigation. */
function cleanUrl() {
  if (!import.meta.client) return
  const url = new URL(window.location.href)
  url.searchParams.delete('mode')
  url.searchParams.delete('code')
  window.history.replaceState({}, '', url.pathname + url.search + url.hash)
}
