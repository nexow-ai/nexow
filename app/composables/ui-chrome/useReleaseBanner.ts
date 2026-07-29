// Release banner visibility. Highlights come from CHANGELOG.md (baked into
// runtimeConfig at build time). Shows once per shipped version until dismissed.
const DISMISSED_KEY = 'nexow-release-banner-dismissed'

export function useReleaseBanner() {
  const { public: { appVersion, releaseHighlights } } = useRuntimeConfig()
  const dismissedVersion = usePersistedNullableStringState(DISMISSED_KEY)

  const highlights = computed(() => releaseHighlights as string[])

  // A brand-new account meets the onboarding robot and this banner in the same
  // breath, and they land on top of each other (worst on phones, where both are
  // full-width). "What's new in v0.7.4" also means nothing to someone who has been
  // here for ten seconds — so the banner waits until onboarding is done. It is
  // once-per-version, not once-only, so nothing is lost by deferring it.
  const { active: onboardingActive } = useOnboarding()

  const visible = computed(() => {
    if (!highlights.value.length) return false
    if (onboardingActive.value) return false
    return dismissedVersion.value !== appVersion
  })

  function dismiss() {
    dismissedVersion.value = appVersion
  }

  return { visible, highlights, dismiss, appVersion }
}
