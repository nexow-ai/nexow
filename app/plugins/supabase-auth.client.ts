// Client-side auth lifecycle glue.
//
// The @nuxtjs/supabase module gives us a reactive useSupabaseUser(); this plugin
// reacts to the sign-in / sign-out transitions to (a) load the profile row,
// (b) drive cloud sync (reconcile on sign-in, stop on sign-out), (c) handle
// the password-recovery deep link, and (d) register the active account in the
// on-device multi-account registry (see useAccounts).

export default defineNuxtPlugin(() => {
  const client = useSupabaseClient()
  const user = useSupabaseUser()
  const { loadProfile, profile } = useAuth()
  const { open, openAuth } = useAuthModal()
  const sync = useSync()
  const aiProvider = useAiProviderPrompt()
  const accounts = useAccounts()

  // Capture the recovery marker before anything rewrites the URL.
  const wantsReset =
    import.meta.client && new URLSearchParams(window.location.search).get('mode') === 'reset'

  // If the auth modal closes during an add-account flow without a new sign-in,
  // drop the pending flag so we don't treat the next boot as an add.
  watch(open, (isOpen, wasOpen) => {
    if (wasOpen && !isOpen) accounts.cancelAddIfAborted()
  })

  watch(
    user,
    (u, prev) => {
      if (u && !prev) {
        // Signed in (fresh login, OAuth/email callback, or restored session).
        void loadProfile().then(async () => {
          const reloading = await accounts.onSignedIn(u, profile.value)
          accounts.clearOverlay()

          // Gate: an account with no @handle yet (e.g. a Google sign-up, which
          // never runs the sign-up form) must claim one before continuing. Skip
          // during password recovery — that flow owns the modal.
          if (!wantsReset && profile.value && !profile.value.username) {
            openAuth('claim-username')
          }

          if (!wantsReset && !reloading) {
            void sync.onSignIn()
            aiProvider.queueOnSignIn()
          }
        })
        if (wantsReset) {
          openAuth('set-password')
          cleanUrl()
        }
      } else if (!u && prev) {
        // Signed out.
        if (accounts.isAdding()) accounts.cancelAddIfAborted()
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
