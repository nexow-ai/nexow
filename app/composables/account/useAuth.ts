// Account identity + auth actions, wrapping the @nuxtjs/supabase client.
//
// Singleton (module-level refs) so the auth modal, the account panel, the profile
// editor and the sync engine all share one reactive source — mirrors the
// useApiKey.ts pattern. The Supabase user itself comes from the module's reactive
// useSupabaseUser(); we add the loaded profile row and the higher-level flows the
// UI needs (email-first check, sign-up/-in, OAuth providers, password reset, profile edit).
//
// This is client-only surface: methods that touch window/origin guard on
// import.meta.client. Auth errors are returned (not thrown) so form steps can show
// them inline; unexpected failures still throw.

import { ref, computed } from 'vue'
import { useSupabaseClient, useSupabaseSession, useSupabaseUser } from '#imports'
import type { OAuthProviderId } from '~/composables/account/useLastOAuthProvider'
import type { Database, Json } from '~/types/database.types'

type ProfileUpsert = Database['public']['Tables']['profiles']['Insert']

export interface Profile {
  id: string
  display_name: string | null
  description: string | null
  avatar_url: string | null
  banner_url: string | null
  username: string | null
  country_code: string | null
  accent_color: string | null
  show_country_on_posts: boolean
  show_accent_on_posts: boolean
  /** Default audience for new posts ('public' | 'followers' | 'friends' | 'private'). */
  default_post_visibility: string
  profile_theme_preset: string | null
  /** Full appearance snapshot (canonicalLook) — sanitized client-side on read. */
  profile_theme: Json | null
  /** Ordered badges pinned to the public profile (`{id,tier,kind}[]`).
   *  `unknown` (not Json): recursive Json blows TS instantiation depth on
   *  profile rows, matching the DB Row typing in database.types.ts. */
  showcase_badges: unknown
  storage_mode: string
  /** Solana address the marketplace pays this author's sales into. Remembered on
   *  the first paid listing so later share dialogs prefill it. */
  payout_wallet: string | null
  /** Seller terms: which version this account signed, with which wallet, and the
   *  wallet signature proving it. Null until they set up selling — a stale version
   *  means they have to sign again (see useSellerSetup). */
  marketplace_terms_version: number | null
  marketplace_terms_wallet: string | null
  marketplace_terms_signature: string | null
  marketplace_terms_signed_at: string | null
  updated_at: string
}

export type ImageBucket = 'avatars' | 'banners'

export interface EmailLookup {
  exists: boolean
  providers: string[]
}

export interface UsernameLookup {
  available: boolean
  valid: boolean
}

export interface SessionTokens {
  access_token: string
  refresh_token: string
  expires_at?: number
}

const _profile = ref<Profile | null>(null)
const _profileLoading = ref(false)

function appOrigin(): string {
  return import.meta.client ? window.location.origin : ''
}

/** Normalize a Supabase error into a short, user-facing string. */
function msg(error: { message?: string } | null | undefined, fallback = 'Something went wrong'): string {
  return error?.message?.trim() || fallback
}

export function useAuth() {
  const client = useSupabaseClient()
  const user = useSupabaseUser()
  const session = useSupabaseSession()

  // Session-aware on purpose: useSupabaseUser (claims) populates asynchronously
  // AFTER the session lands, so right after sign-in / on a fresh page there is a
  // beat where the session exists but claims don't. UI gates must never aim a
  // sign-in prompt at a signed-in user during that beat. Actions that need the
  // uid still null-check userId themselves.
  const isAuthenticated = computed(() => !!user.value || !!session.value)
  // useSupabaseUser() holds the JWT claims (not a User), so the id is `sub`.
  const userId = computed<string | null>(() => user.value?.sub ?? user.value?.id ?? null)
  const email = computed(() => user.value?.email ?? null)
  // A user that only signed up through Google has no password identity, so
  // "change password" is hidden for them.
  const providers = computed<string[]>(() => {
    const list = (user.value?.app_metadata as { providers?: string[] } | undefined)?.providers
    return Array.isArray(list) ? list : []
  })
  const hasPassword = computed(() => providers.value.includes('email'))

  // ---- email-first flow ----------------------------------------------------

  /** Ask the server whether an email is already registered (and via which
   *  providers) so the modal can branch to login vs. sign-up. */
  async function checkEmail(rawEmail: string): Promise<EmailLookup> {
    const email = rawEmail.trim().toLowerCase()
    return await $fetch<EmailLookup>('/api/auth/exists', {
      method: 'POST',
      body: { email }
    })
  }

  /** Ask the server whether a community handle is still free (the browser can't
   *  read profiles pre-sign-in). Returns { available, valid }. */
  async function checkUsername(rawUsername: string): Promise<UsernameLookup> {
    const username = rawUsername.trim().toLowerCase()
    return await $fetch<UsernameLookup>('/api/auth/username', {
      method: 'POST',
      body: { username }
    })
  }

  // ---- auth actions --------------------------------------------------------

  async function signInWithPassword(rawEmail: string, password: string): Promise<{ error?: string }> {
    const { error } = await client.auth.signInWithPassword({
      email: rawEmail.trim().toLowerCase(),
      password
    })
    return error ? { error: msg(error, 'Could not sign in') } : {}
  }

  /** Create an account, claiming the community handle. With email confirmations
   *  on (our default), no session is returned yet — the caller shows a "check your
   *  email" step. The username rides along as user metadata and is written into the
   *  profile row (reserving the handle) by the handle_new_user trigger. */
  async function signUp(rawEmail: string, password: string, username: string): Promise<{ error?: string; needsConfirmation: boolean }> {
    const { data, error } = await client.auth.signUp({
      email: rawEmail.trim().toLowerCase(),
      password,
      options: {
        emailRedirectTo: `${appOrigin()}/`,
        data: { username: username.trim().toLowerCase() }
      }
    })
    if (error) return { error: msg(error, 'Could not create account'), needsConfirmation: false }
    // session present ⇒ confirmations are off and the user is already in.
    return { needsConfirmation: !data.session }
  }

  /** Re-send the signup confirmation email (the waiting room's "Resend" button).
   *  Supabase enforces its own per-address cooldown on top of the UI's. */
  async function resendConfirmation(rawEmail: string): Promise<{ error?: string }> {
    const { error } = await client.auth.resend({
      type: 'signup',
      email: rawEmail.trim().toLowerCase(),
      options: { emailRedirectTo: `${appOrigin()}/` }
    })
    return error ? { error: msg(error, 'Could not resend the email') } : {}
  }

  /** Whether the address's account is confirmed yet. Server-checked — the browser
   *  has no session before confirmation — and polled by the waiting room so a link
   *  clicked on another device still signs this tab in. */
  async function checkEmailConfirmed(rawEmail: string): Promise<{ confirmed: boolean }> {
    return await $fetch<{ confirmed: boolean }>('/api/auth/confirmed', {
      method: 'POST',
      body: { email: rawEmail.trim().toLowerCase() }
    })
  }

  async function signInWithOAuth(provider: OAuthProviderId): Promise<{ error?: string }> {
    // Come back to the page the sign-in started from (community post, profile…),
    // not the dashboard root. Path only — carrying the current query along could
    // collide with the ?code= the provider appends. Requires the Supabase
    // redirect-URL allowlist to cover sub-paths (e.g. `https://<domain>/**`);
    // an unlisted path falls back to the Site URL, i.e. the old behaviour.
    const path = import.meta.client ? window.location.pathname : '/'
    const options: { redirectTo: string; scopes?: string; queryParams?: Record<string, string> } = {
      redirectTo: `${appOrigin()}${path}`
    }
    if (provider === 'google') {
      // Some Google accounts fail without an explicit email scope.
      options.scopes = 'https://www.googleapis.com/auth/userinfo.email'
      // Always show Google's account chooser. Without it Google silently SSOs
      // into the last-used account — which turns "add another account" into a
      // no-op and strands users with several Google identities.
      options.queryParams = { prompt: 'select_account' }
    }
    const { error } = await client.auth.signInWithOAuth({ provider, options })
    const label = provider.charAt(0).toUpperCase() + provider.slice(1)
    return error ? { error: msg(error, `Could not start ${label} sign-in`) } : {}
  }

  async function resetPassword(rawEmail: string): Promise<{ error?: string }> {
    // The ?mode=reset marker lets the client open the "set new password" step on
    // return — PKCE fires SIGNED_IN, not PASSWORD_RECOVERY, so we can't rely on
    // the event alone.
    const { error } = await client.auth.resetPasswordForEmail(rawEmail.trim().toLowerCase(), {
      redirectTo: `${appOrigin()}/?mode=reset`
    })
    return error ? { error: msg(error, 'Could not send reset email') } : {}
  }

  async function updatePassword(password: string): Promise<{ error?: string }> {
    const { error } = await client.auth.updateUser({ password })
    if (error) return { error: msg(error, 'Could not update password') }
    // Tell the security log. The change went straight from this browser to GoTrue,
    // so no route of ours saw it — the endpoint corroborates the claim against
    // auth.users.updated_at before writing, and a failure here is never worth
    // failing a password change over.
    void $fetch('/api/security/event', { method: 'POST', body: { kind: 'password_changed' } }).catch(() => {})
    return {}
  }

  async function signOut(): Promise<void> {
    await client.auth.signOut()
    _profile.value = null
  }

  /** The current session's tokens, or null when signed out. Used by the
   *  multi-account registry to remember a session so it can be re-activated
   *  (via setSession) when the user switches back to this account — no password
   *  re-entry. Tokens are sealed at rest by the registry, never held in the URL. */
  async function currentSessionTokens(): Promise<SessionTokens | null> {
    const { data } = await client.auth.getSession()
    const s = data.session
    if (!s?.access_token || !s?.refresh_token) return null
    return { access_token: s.access_token, refresh_token: s.refresh_token, expires_at: s.expires_at }
  }

  // ---- profile -------------------------------------------------------------

  async function loadProfile(): Promise<void> {
    const id = userId.value
    if (!id) {
      _profile.value = null
      return
    }
    _profileLoading.value = true
    try {
      const { data, error } = await client
        .from('profiles')
        .select('*')
        .eq('id', id)
        .maybeSingle()
      if (error) {
        console.warn('[nexow] could not load profile', error)
        return
      }
      _profile.value = (data as Profile | null) ?? null
    } finally {
      _profileLoading.value = false
    }
  }

  async function updateProfile(fields: Partial<Omit<Profile, 'id' | 'updated_at'>>): Promise<{ error?: string }> {
    const id = userId.value
    if (!id) return { error: 'Not signed in' }
    // Cast: Profile keeps showcase_badges as unknown for read-side TS depth,
    // while Insert expects Json for jsonb columns.
    const patch = { ...fields, id, updated_at: new Date().toISOString() } as ProfileUpsert
    const { data, error } = await client
      .from('profiles')
      .upsert(patch, { onConflict: 'id' })
      .select()
      .single()
    if (error) return { error: msg(error, 'Could not save profile') }
    if (data) _profile.value = data as Profile
    return {}
  }

  /** Upload a profile image to its bucket and point the profile field at it. */
  async function uploadImage(file: File, bucket: ImageBucket): Promise<{ url?: string; error?: string }> {
    const id = userId.value
    if (!id) return { error: 'Not signed in' }
    const ext = (file.name.split('.').pop() || 'png').toLowerCase().replace(/[^a-z0-9]/g, '') || 'png'
    const kind = bucket === 'avatars' ? 'avatar' : 'banner'
    const path = `${id}/${kind}-${Date.now()}.${ext}`
    const { error: upErr } = await client.storage
      .from(bucket)
      .upload(path, file, { upsert: true, cacheControl: '3600', contentType: file.type || undefined })
    if (upErr) return { error: msg(upErr, 'Could not upload image') }
    const { data } = client.storage.from(bucket).getPublicUrl(path)
    const field = bucket === 'avatars' ? 'avatar_url' : 'banner_url'
    const res = await updateProfile({ [field]: data.publicUrl })
    if (res.error) return { error: res.error }
    return { url: data.publicUrl }
  }

  return {
    // state
    user,
    userId,
    profile: _profile,
    profileLoading: _profileLoading,
    isAuthenticated,
    email,
    providers,
    hasPassword,
    // email-first
    checkEmail,
    checkUsername,
    // auth
    signInWithPassword,
    signUp,
    resendConfirmation,
    checkEmailConfirmed,
    signInWithOAuth,
    resetPassword,
    updatePassword,
    signOut,
    currentSessionTokens,
    // profile
    loadProfile,
    updateProfile,
    uploadImage
  }
}
