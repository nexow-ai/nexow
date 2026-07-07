export type OAuthProviderId = 'google' | 'apple' | 'github'

const VALID: OAuthProviderId[] = ['google', 'apple', 'github']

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
  return VALID.includes(value as OAuthProviderId)
}

export function useLastOAuthProvider() {
  const raw = usePersistedNullableStringState('nexow-last-oauth-provider')
  const lastUsed = computed<OAuthProviderId | null>(() => {
    const v = raw.value
    return v && isOAuthProviderId(v) ? v : null
  })

  function markUsed(provider: OAuthProviderId) {
    raw.value = provider
  }

  return { lastUsed, markUsed }
}
