// The avatar the boot splash shows in place of the Nexow mark (Themes → Loader →
// "Profile picture", Supporter).
//
// The splash (app/spa-loading-template.html) paints before any bundle parses and
// long before auth resolves, so it cannot ask who you are. It reads ONE
// device-local key instead, kept current from the loaded profile by
// plugins/splash-avatar.client.ts. Device-local on purpose: the key is never part
// of settings sync — every device mirrors its own signed-in account.
//
// The cache only ever changes on a FACT, never on "not known yet": a boot where
// the session or the profile hasn't resolved leaves it alone, so the next boot
// doesn't flip back to the mark because this one was slow.

export const SPLASH_AVATAR_KEY = 'nexow-splash-avatar'

/** Only https URLs and same-origin paths reach an <img src> on the splash. A
 *  protocol-relative `//host` is not same-origin, so it's refused too. Keep in
 *  step with the template's own check. */
export function isSafeAvatarUrl(url: unknown): url is string {
  if (typeof url !== 'string' || url.length > 2048) return false
  return /^https:\/\/[^\s"'<>]+$/i.test(url) || /^\/(?!\/)[^\s"'<>]*$/.test(url)
}

export interface SplashAvatarState {
  /** The user's (raw, ungated) `splashAvatar` pref. The splash applies the tier
   *  gate itself from the cached tier, like it does for loader styles. */
  enabled: boolean
  /** True once the session is known to be signed out (not merely unresolved). */
  signedOut: boolean
  /** The loaded profile row, or null while it hasn't loaded. */
  profile: { avatar_url?: string | null } | null
}

/** Write (or clear) the cached avatar from what is KNOWN right now. */
export function syncSplashAvatar(state: SplashAvatarState, storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>): void {
  try {
    if (!state.enabled || state.signedOut) {
      storage.removeItem(SPLASH_AVATAR_KEY)
      return
    }
    // Signed in, but whose profile? Not loaded yet — keep what we have.
    if (!state.profile) return
    const url = state.profile.avatar_url
    if (isSafeAvatarUrl(url)) {
      if (storage.getItem(SPLASH_AVATAR_KEY) !== url) storage.setItem(SPLASH_AVATAR_KEY, url)
    } else {
      storage.removeItem(SPLASH_AVATAR_KEY)
    }
  } catch {
    // Storage blocked or full: the splash simply keeps the mark.
  }
}
