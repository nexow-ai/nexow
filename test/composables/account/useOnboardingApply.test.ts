// @vitest-environment nuxt
//
// The bridge from the NEXO onboarding terminal's answers into real app state.
//
// Its contract is written in the source header and is entirely about failure
// modes: onboarding runs immediately after signup, so a flaky (or impossible,
// because the email isn't confirmed yet) profile PATCH must never block or throw
// back into the conversation — while the LOCAL half (theme accent, locale) has
// to apply regardless, signed in or not. The other load-bearing rule is that a
// favourite colour is not a light-or-dark preference: it lands on BOTH themes.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent, reactive } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'

const { auth, i18n } = vi.hoisted(() => ({
  auth: {
    isAuthenticated: { value: true },
    // Params declared so `updateProfile.mock.calls[0][0]` is indexable.
    updateProfile: vi.fn(
      async (_fields: Record<string, unknown>): Promise<{ error?: string }> => ({})
    )
  },
  i18n: {
    setLocale: vi.fn(async (_code: string): Promise<void> => {}),
    t: (key: string) => key
  }
}))

const colorModeState = reactive({ value: 'light', preference: 'system' })
mockNuxtImport('useColorMode', () => () => colorModeState)
mockNuxtImport('useAuth', () => () => auth)
mockNuxtImport('useI18n', () => () => i18n)
// The locale goes through the account preference (switch + record); its own
// behaviour is covered in useLocalePreference.test.ts.
mockNuxtImport('useLocalePreference', () => () => ({
  choose: (code: string) => i18n.setLocale(code)
}))

import { useOnboardingApply } from '~/composables/account/useOnboardingApply'
import { useAppearance, __resetAppearanceApplyLayer } from '~/composables/settings/useAppearance'

let apply: ReturnType<typeof useOnboardingApply>
let appearance: ReturnType<typeof useAppearance>

const Harness = defineComponent({
  setup() {
    appearance = useAppearance()
    apply = useOnboardingApply()
    return () => null
  }
})

function lastPatch(): Record<string, unknown> {
  return auth.updateProfile.mock.calls.at(-1)![0]
}

/** The composable logs (never throws) on a failed profile write — silence the
 *  noise while keeping the call assertable. */
function silenceWarn() {
  return vi.spyOn(console, 'warn').mockImplementation(() => {})
}

describe('useOnboardingApply', () => {
  let warn: ReturnType<typeof silenceWarn>

  beforeEach(async () => {
    __resetAppearanceApplyLayer()
    localStorage.clear()
    auth.isAuthenticated.value = true
    auth.updateProfile.mockReset()
    auth.updateProfile.mockResolvedValue({})
    i18n.setLocale.mockReset()
    i18n.setLocale.mockResolvedValue(undefined)
    warn = silenceWarn()
    await mountSuspended(Harness)
    appearance.resetAll()
  })

  afterEach(() => {
    warn.mockRestore()
  })

  describe('applyName', () => {
    it('writes the trimmed display name to the profile', async () => {
      await apply.applyName('  Ada Lovelace  ')
      expect(auth.updateProfile).toHaveBeenCalledTimes(1)
      expect(lastPatch()).toEqual({ display_name: 'Ada Lovelace' })
    })

    it('skips a blank answer rather than blanking the profile', async () => {
      await apply.applyName('   ')
      expect(auth.updateProfile).not.toHaveBeenCalled()
    })
  })

  describe('applyColor', () => {
    it('lands the same accent on BOTH themes (a favourite colour is not a mode preference)', async () => {
      await apply.applyColor('#AABBCC')

      expect(appearance.prefs.value.themes.light.accent).toEqual({ type: 'custom', hex: '#aabbcc' })
      expect(appearance.prefs.value.themes.dark.accent).toEqual({ type: 'custom', hex: '#aabbcc' })
    })

    it('normalizes a shorthand hex before it reaches either the theme or the profile', async () => {
      await apply.applyColor('ABC')
      expect(appearance.prefs.value.themes.light.accent).toEqual({ type: 'custom', hex: '#aabbcc' })
      expect(lastPatch()).toEqual({ accent_color: '#aabbcc' })
    })

    it('marks the appearance as edited so the change persists as a custom look', async () => {
      // touched() is what clears activePreset — the observable proof it ran.
      appearance.prefs.value.activePreset = 'nexow'
      await apply.applyColor('#123456')
      expect(appearance.prefs.value.activePreset).toBeNull()
    })

    it('ignores an unparseable colour completely', async () => {
      const before = JSON.stringify(appearance.prefs.value.themes)
      await apply.applyColor('not-a-colour')
      expect(JSON.stringify(appearance.prefs.value.themes)).toBe(before)
      expect(auth.updateProfile).not.toHaveBeenCalled()
    })
  })

  describe('applyCountry', () => {
    it('upper-cases the code for the profile flag', async () => {
      await apply.applyCountry('es')
      expect(lastPatch()).toEqual({ country_code: 'ES' })
    })

    it('clears the flag on "rather not say"', async () => {
      await apply.applyCountry(null)
      expect(lastPatch()).toEqual({ country_code: null })
    })
  })

  describe('applyLocale', () => {
    it('flips the app locale immediately', async () => {
      await apply.applyLocale('es')
      expect(i18n.setLocale).toHaveBeenCalledWith('es')
    })

    it('never lets a failed locale switch break the conversation', async () => {
      i18n.setLocale.mockRejectedValue(new Error('chunk load failed'))
      await expect(apply.applyLocale('es')).resolves.toBeUndefined()
      expect(warn).toHaveBeenCalled()
    })
  })

  describe('when the user is not signed in yet', () => {
    beforeEach(() => {
      auth.isAuthenticated.value = false
    })

    it('still applies the local half, and sends nothing to the profile', async () => {
      await apply.applyColor('#abcdef')
      await apply.applyName('Ada')
      await apply.applyCountry('fr')
      await apply.applyLocale('es')

      expect(appearance.prefs.value.themes.dark.accent).toEqual({ type: 'custom', hex: '#abcdef' })
      expect(i18n.setLocale).toHaveBeenCalledWith('es')
      expect(auth.updateProfile).not.toHaveBeenCalled()
    })
  })

  describe('profile writes are best-effort', () => {
    it('logs a returned error instead of rejecting', async () => {
      auth.updateProfile.mockResolvedValue({ error: 'row level security' })
      await expect(apply.applyName('Ada')).resolves.toBeUndefined()
      expect(warn).toHaveBeenCalled()
    })

    it('swallows a thrown error (offline right after signup)', async () => {
      auth.updateProfile.mockRejectedValue(new Error('network down'))
      await expect(apply.applyCountry('de')).resolves.toBeUndefined()
      expect(warn).toHaveBeenCalled()
    })

    it('applies the accent locally even when the profile write blows up', async () => {
      auth.updateProfile.mockRejectedValue(new Error('network down'))
      await apply.applyColor('#00ff00')
      expect(appearance.prefs.value.themes.light.accent).toEqual({ type: 'custom', hex: '#00ff00' })
    })
  })
})
