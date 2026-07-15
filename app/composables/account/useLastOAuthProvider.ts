export type OAuthProviderId = 'google' | 'apple' | 'github'
export type AuthMethodId = OAuthProviderId | 'email'

const VALID_OAUTH: OAuthProviderId[] = ['google', 'apple', 'github']
const VALID_AUTH: AuthMethodId[] = [...VALID_OAUTH, 'email']

/** Ctrl/Cmd + letter shortcuts shown on the auth modal OAuth buttons. */
export const OAUTH_PROVIDER_SHORTCUTS: Record<OAuthProviderId, string> = {
  google: 'meta_g',
  apple: 'meta_a',
  github: 'meta_h',
}

export function oauthShortcutKey(provider: OAuthProviderId): string {
  return OAUTH_PROVIDER_SHORTCUTS[provider].split('_').pop()!.toUpperCase()
}

export function isOAuthProviderId(value: string): value is OAuthProviderId {
  return VALID_OAUTH.includes(value as OAuthProviderId)
}

export function isAuthMethodId(value: string): value is AuthMethodId {
  return VALID_AUTH.includes(value as AuthMethodId)
}

export function useLastOAuthProvider() {
  const raw = usePersistedNullableStringState('nexow-last-oauth-provider')
  const lastUsed = computed<AuthMethodId | null>(() => {
    const v = raw.value
    return v && isAuthMethodId(v) ? v : null
  })

  function markUsed(method: AuthMethodId) {
    raw.value = method
  }

  return { lastUsed, markUsed }
}
