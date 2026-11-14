// Writes the terminal's answers straight into real app state, one answer at a
// time, so the app repaints while the robot is still talking: the accent lands on
// the chrome mid-conversation, the language flips the very next line the robot
// speaks. Nothing is batched to the end.
//
// Profile writes are best-effort: onboarding runs right after signup, and a
// flaky profile PATCH must never block or fail the conversation. The local-only
// half (theme accent, locale) always applies, signed in or not.

import { normalizeHex } from '~/onboarding/script'

export function useOnboardingApply() {
  const auth = useAuth()
  const { prefs, touched } = useAppearance()
  const localePref = useLocalePreference()

  /** Fire-and-forget profile patch — logs, never throws, never blocks the flow. */
  async function patchProfile(fields: Parameters<typeof auth.updateProfile>[0]) {
    if (!auth.isAuthenticated.value) return
    try {
      const { error } = await auth.updateProfile(fields)
      if (error) console.warn('[nexow] onboarding profile update failed', error)
    }
    catch (err) {
      console.warn('[nexow] onboarding profile update threw', err)
    }
  }

  /** Name → the community display name. */
  async function applyName(name: string) {
    const display = name.trim()
    if (!display) return
    await patchProfile({ display_name: display })
  }

  /** Favorite color → the theme accent for BOTH modes (a favorite color isn't a
   *  light-or-dark preference) plus the profile accent shown on posts. */
  async function applyColor(color: string) {
    const hex = normalizeHex(color)
    if (!hex) return
    prefs.value.themes.light.accent = { type: 'custom', hex }
    prefs.value.themes.dark.accent = { type: 'custom', hex }
    touched()
    await patchProfile({ accent_color: hex })
  }

  /** Country → the flag on the public profile. null clears it ("rather not say"). */
  async function applyCountry(code: string | null) {
    await patchProfile({ country_code: code ? code.toUpperCase() : null })
  }

  /** Language → the app locale, immediately (non-English messages are downloaded on
   *  the switch), and the account's language preference when signed in. */
  async function applyLocale(code: string) {
    try {
      await localePref.choose(code)
    }
    catch (err) {
      console.warn('[nexow] onboarding locale switch failed', err)
    }
  }

  return { applyName, applyColor, applyCountry, applyLocale }
}
