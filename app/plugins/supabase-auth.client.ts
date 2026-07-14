// Client-side auth lifecycle glue — and, since the cloud-default rewrite, the boot
// orchestrator.
//
// The @nuxtjs/supabase module restores the cookie session before user plugins run;
// this plugin reacts to the sign-in / sign-out transitions to (a) load the profile
// row, (b) resolve the account's storage mode and run the cloud boot (legacy
// migration → hydration → realtime feed), (c) drive the auth-wall boot state,
// (d) handle the password-recovery deep link, and (e) register the active account
// in the on-device multi-account registry (see useAccounts).
//
// The dashboard requires a session (useAppBoot gates pages/index.vue): 'wall' shows
// the full-screen auth surface, 'hydrating' holds the splash until the account's
// cloud data is in memory, 'ready' mounts the workspace.

import { ACCOUNT_SWITCH_TOAST_ID, isAccountSwitchInProgress } from '~/composables/account/useAccounts'
import { setBootState, setBootRetry } from '~/composables/account/useAppBoot'
import { setSyncSession } from '~/sync/session'
import { setStorageMode, type StorageMode } from '~/sync/mode'
import { installLocalMirrorReplication } from '~/sync/localMirror'
import { hydrateFromCloud, startDocFeed, stopDocFeed, registerSettingsApplier } from '~/sync/replicator'
import { migrateLegacyIfNeeded } from '~/sync/migrateLegacy'

/** How long the PKCE ?code= exchange may keep the splash up before falling back to
 *  the wall (a dead code param must not brick the boot). */
const PKCE_SETTLE_TIMEOUT_MS = 8_000

export default defineNuxtPlugin((nuxtApp) => {
  const client = useSupabaseClient()
  const user = useSupabaseUser()
  const { loadProfile, profile } = useAuth()
  const { open, openAuth } = useAuthModal()
  const aiProvider = useAiProviderPrompt()
  const accounts = useAccounts()
  const toast = useToast()

  // The replication layer's auth surface (uid()/liveUid() gate every network call).
  setSyncSession(client, user)

  // Capture the recovery marker before anything rewrites the URL.
  const wantsReset =
    import.meta.client && new URLSearchParams(window.location.search).get('mode') === 'reset'

  // A PKCE exchange in flight (?code=…) means "signed in, just not settled yet" —
  // hold the splash instead of flashing the wall mid-exchange.
  let pendingExchange =
    import.meta.client && new URLSearchParams(window.location.search).has('code')
  let exchangeTimer: ReturnType<typeof setTimeout> | null = null
  if (pendingExchange) {
    exchangeTimer = setTimeout(() => {
      pendingExchange = false
      if (!user.value) setBootState('wall')
    }, PKCE_SETTLE_TIMEOUT_MS)
  }

  // Remote settings docs applied by the replicator: re-read the stores whose keys
  // changed so another device's theme/shortcut/AI-pref edits land live.
  registerSettingsApplier((keys) => {
    try {
      if (keys.some((k) => k.startsWith('nexow-appearance'))) {
        useAppearance().reloadPrefsFromStorage()
      }
      if (keys.includes('nexow-shortcut-overrides')) {
        useShortcutConfig().reloadFromStorage()
      }
      if (keys.includes('nexow-ai-mode') || keys.includes('nexow-ai-model')) {
        useApiKey().reloadFromStorage()
      }
      if (keys.includes('nexow-locale')) {
        const locale = localStorage.getItem('nexow-locale')
        if (locale) void (nuxtApp.$i18n as { setLocale?: (l: string) => Promise<void> })?.setLocale?.(locale)
      }
    } catch {
      /* a failed live re-read self-heals on the next boot */
    }
  })

  /** The cloud boot: resolve mode → migrate legacy copies → hydrate → go live. */
  async function bootForUser(u: { sub?: string; id?: string }): Promise<void> {
    setBootState('hydrating')
    try {
      const mode = ((profile.value as { storage_mode?: string } | null)?.storage_mode ?? 'cloud') as StorageMode
      if (mode === 'local') {
        // Privacy mode: the device IS the store — boot exactly like the old
        // local-first app. (The privacy flows manage banking/restores.)
        setStorageMode('local')
        setBootState('ready')
        return
      }
      // Legacy copies migrate while the store seams still read IndexedDB.
      setStorageMode('local')
      await migrateLegacyIfNeeded()
      setStorageMode('cloud')
      installLocalMirrorReplication()
      await hydrateFromCloud()
      startDocFeed(userId(u) ?? '')
      setBootState('ready')
    } catch (err) {
      setBootState('error', err instanceof Error ? err.message : String(err))
    }
  }
  setBootRetry(() => {
    const u = user.value
    if (u) void bootForUser(u)
  })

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
        if (exchangeTimer) {
          clearTimeout(exchangeTimer)
          exchangeTimer = null
        }
        pendingExchange = false
        void loadProfile().then(async () => {
          const reloading = await accounts.onSignedIn(u, profile.value)
          accounts.clearSwitchNotice()
          toast.remove(ACCOUNT_SWITCH_TOAST_ID)

          if (!wantsReset && profile.value && !profile.value.username) {
            openAuth('claim-username')
          }

          if (!wantsReset && !reloading && !isAccountSwitchInProgress()) {
            // An in-progress account switch runs its own hydration as part of the
            // swap; double-hydrating here would race it.
            await bootForUser(u)
            aiProvider.queueOnSignIn()
          }
        })
        if (wantsReset) {
          openAuth('set-password')
          cleanUrl()
        }
      } else if (!u && prev) {
        if (accounts.isAdding()) accounts.cancelAddIfAborted()
        // Involuntary session loss (expiry/revocation) — NOT the user's logout flow
        // (which wipes and reloads itself). Stop replicating and show the wall;
        // local data is left alone so a flaky refresh can't destroy anything.
        stopDocFeed()
        setBootState('wall')
      } else if (!u && !pendingExchange) {
        // First boot, signed out: the wall.
        setBootState('wall')
      }
    },
    { immediate: true }
  )

  // Belt-and-suspenders for the implicit/hash flow, which does emit
  // PASSWORD_RECOVERY. Do NOT await a supabase call synchronously in this
  // callback — it holds an internal navigator lock and will deadlock; defer.
  const { data: sub } = client.auth.onAuthStateChange((event, session) => {
    if (event === 'PASSWORD_RECOVERY') {
      queueMicrotask(() => openAuth('set-password'))
    } else if (event === 'TOKEN_REFRESHED' || event === 'SIGNED_IN') {
      // The session just rotated its single-use refresh token (TOKEN_REFRESHED), or a new
      // one was established (SIGNED_IN — which setSession also emits during a switch).
      // Re-seal it from the session THE EVENT CARRIED so the switcher never restores a
      // consumed token: replaying one trips Supabase's reuse detection, which revokes the
      // session family and forces a full re-login.
      //
      // Deliberately NOT keyed off useSupabaseUser() — on boot Supabase refreshes the
      // restored session before that ref populates, so a re-seal reading the ref would bail
      // and leave a stale token sealed. Defer — see the navigator-lock caveat above.
      queueMicrotask(() => {
        void accounts.persistSession(session)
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
