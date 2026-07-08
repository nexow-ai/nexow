// Release banner visibility. Shows once per shipped version until dismissed;
// the dismissed version is persisted so upgrades re-surface the banner.
import { releaseNotesFor } from '~/data/releaseNotes'

const DISMISSED_KEY = 'nexow-release-banner-dismissed'

export function useReleaseBanner() {
  const { public: { appVersion } } = useRuntimeConfig()
  const dismissedVersion = usePersistedNullableStringState(DISMISSED_KEY)

  const notes = computed(() => releaseNotesFor(appVersion))

  const visible = computed(() => {
    if (!notes.value) return false
    return dismissedVersion.value !== appVersion
  })

  function dismiss() {
    dismissedVersion.value = appVersion
  }

  return { visible, notes, dismiss, appVersion }
}
