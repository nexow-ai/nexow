// Release banner visibility. Highlights come from CHANGELOG.md (baked into
// runtimeConfig at build time). Shows once per shipped version until dismissed.
const DISMISSED_KEY = 'nexow-release-banner-dismissed'

export function useReleaseBanner() {
  const { public: { appVersion, releaseHighlights } } = useRuntimeConfig()
  const dismissedVersion = usePersistedNullableStringState(DISMISSED_KEY)

  const highlights = computed(() => releaseHighlights as string[])

  const visible = computed(() => {
    if (!highlights.value.length) return false
    return dismissedVersion.value !== appVersion
  })

  function dismiss() {
    dismissedVersion.value = appVersion
  }

  return { visible, highlights, dismiss, appVersion }
}
