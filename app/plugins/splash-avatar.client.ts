// Keeps the boot splash's avatar cache (see ~/utils/appearance/splashAvatar) in
// step with the signed-in profile and the Themes → Loader "Profile picture"
// switch. The splash reads that key before anything else runs.
//
// "Signed out" is only believed on a TRANSITION (a user we had, now gone) — at
// boot the session restores asynchronously, and treating that gap as a sign-out
// would wipe the cache on every load. An account switch reloads into the new
// account and its profile load overwrites the cache.
import { watch } from 'vue'
import { syncSplashAvatar } from '~/utils/appearance/splashAvatar'

export default defineNuxtPlugin(() => {
  const { prefs } = useAppearance()
  const { userId, profile } = useAuth()
  // Nothing to mirror without these refs. Component tests stub useAuth / useAppearance with
  // only the parts they need (`{ userId }`), and an unguarded `.value` here was an unhandled
  // rejection that failed the whole vitest run.
  if (!prefs || !userId || !profile) return

  let signedOut = false
  watch(userId, (now, before) => {
    if (before && !now) signedOut = true
    else if (now) signedOut = false
  })

  watch(
    () => [prefs.value.splashAvatar, userId.value, profile.value?.avatar_url, !!profile.value] as const,
    () => {
      syncSplashAvatar({
        enabled: prefs.value.splashAvatar,
        signedOut,
        profile: profile.value
      }, localStorage)
    },
    { immediate: true }
  )
})
