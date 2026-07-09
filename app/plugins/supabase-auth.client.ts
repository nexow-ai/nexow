// Client-side auth lifecycle glue.
//
// The @nuxtjs/supabase module gives us a reactive useSupabaseUser(); this plugin
// reacts to the sign-in / sign-out transitions to (a) load the profile row,
// (b) drive cloud sync (reconcile on sign-in, stop on sign-out), (c) handle
// the password-recovery deep link, and (d) register the active account in the
// on-device multi-account registry (see useAccounts).

import { ACCOUNT_SWITCH_TOAST_ID } from '~/composables/account/useAccounts'

export default defineNuxtPlugin(() => {
  const client = useSupabaseClient()
  const user = useSupabaseUser()
  const { loadProfile, profile } = useAuth()
  const { open, openAuth } = useAuthModal()
  const sync = useSync()
  const aiProvider = useAiProviderPrompt()
  const accounts = useAccounts()
  const toast = useToast()

  // Capture the recovery marker before anything rewrites the URL.
  const wantsReset =
    import.meta.client && new URLSearchParams(window.location.search).get('mode') === 'reset'

  // If the auth modal closes during an add-account flow without a new sign-in,
  // drop the pending flag so we don't treat the next boot as an add.
  watch(open, (isOpen, wasOpen) => {
    if (wasOpen && !isOpen) accounts.cancelAddIfAborted()
  })

  // Keep the switcher @username in sync after the claim-username gate.
  watch(() => profile.value?.username, (username, prev) => {
    if (username && username !== prev && user.value) {
      void accounts.refreshActiveProfile(user.value, profile.value)
    }
  })

  watch(
    user,
    (u, prev) => {
      const uid = userId(u)
      const prevUid = userId(prev ?? null)
      // Fresh sign-in, restored session, OR a session swap (e.g. "add account"
      // while already signed in — Supabase goes straight from user A to B, never
      // through null, so `u && !prev` alone would miss it).
      const signedIn = !!u && (!prevUid || uid !== prevUid)

      if (signedIn) {
        void loadProfile().then(async () => {
          const reloading = await accounts.onSignedIn(u, profile.value)
          accounts.clearSwitchNotice()
          toast.remove(ACCOUNT_SWITCH_TOAST_ID)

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
    } else if (event === 'TOKEN_REFRESHED') {
      // The live session just rotated its single-use refresh token. Re-seal the
      // active account so the multi-account switcher never restores a consumed
      // token (which reuse detection would revoke). Defer — see the lock caveat.
      queueMicrotask(() => {
        void accounts.syncActiveSession()
      })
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

function userId(u: { sub?: string; id?: string } | null | undefined): string | null {
  return u?.sub ?? u?.id ?? null
}
