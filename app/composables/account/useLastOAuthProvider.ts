export type OAuthProviderId = 'google' | 'apple' | 'github'

const VALID: OAuthProviderId[] = ['google', 'apple', 'github']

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
