// The profile theme picker's contract is entirely about what it WRITES into the
// selection, because that value is what a visitor's browser ends up rendering.
// Two rules carry the feature: a built-in preset ships its id AND a resolved
// snapshot (the id column is only a back-compat fallback), while one of the
// user's own themes ships a FROZEN snapshot and no id — so later edits to the
// source theme never retro-change a published profile. The highlight logic is
// the visible half of that: a preset lights up by id, a user theme lights up
// only while the stored snapshot still *is* that theme's look.

import { describe, it, expect, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import ProfileThemePicker from '~/components/account/ProfileThemePicker.vue'
import {
  useAppearance, canonicalLook, sameLook, sanitizePrefs, type UserTheme
} from '~/composables/settings/useAppearance'
import { applyPreset, PRESETS } from '~/utils/appearance/appearancePresets'
import type { ProfileThemeSelection } from '~/utils/profile/theme'

function theme(id: string, name: string, presetId: string): UserTheme {
  return {
    id,
    name,
    description: null,
    isShared: false,
    createdAt: 1,
    updatedAt: 1,
    prefs: canonicalLook(applyPreset(presetId))
  }
}

function mount(modelValue: ProfileThemeSelection): Promise<VueWrapper> {
  return mountSuspended(ProfileThemePicker, { props: { modelValue } }) as unknown as Promise<VueWrapper>
}

function pressedLabels(wrapper: VueWrapper): string[] {
  return wrapper.findAll('button[aria-pressed="true"]')
    .map((b) => b.attributes('aria-label'))
    .filter((label): label is string => !!label)
}

/** The gallery folds "All" to its featured first row; unfold it. */
async function showAll(wrapper: VueWrapper): Promise<void> {
  const toggle = wrapper.findAll('button').find(b => b.text().startsWith('Show all'))
  expect(toggle).toBeTruthy()
  await toggle!.trigger('click')
}

function lastSelection(wrapper: VueWrapper): ProfileThemeSelection {
  const events = wrapper.emitted('update:modelValue') as unknown[][] | undefined
  return events![events!.length - 1]![0] as ProfileThemeSelection
}

beforeEach(() => {
  useAppearance().userThemes.value = []
})

describe('AccountProfileThemePicker — built-in presets', () => {
  it('offers every built-in preset by name', async () => {
    const wrapper = await mount({ preset: null, snapshot: null })
    await showAll(wrapper)
    const text = wrapper.text()
    for (const preset of PRESETS) expect(text).toContain(preset.label)
  })

  it('unfolds by itself when the stored preset sits below the fold', async () => {
    // Terminal is not in the featured first row — the picker must not hide the
    // very thing the profile is wearing.
    const wrapper = await mount({ preset: 'terminal', snapshot: null })
    expect(wrapper.find('button[aria-label="Terminal"]').exists()).toBe(true)
  })

  it('locks premium presets for a free account: the card opens the upgrade, nothing is written', async () => {
    const wrapper = await mount({ preset: null, snapshot: null })
    const aurora = wrapper.find('button[aria-label="Aurora"]')
    expect(aurora.exists()).toBe(true)
    await aurora.trigger('click')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  it('highlights the default preset on a legacy row with neither preset nor snapshot', async () => {
    const wrapper = await mount({ preset: null, snapshot: null })
    expect(pressedLabels(wrapper)).toEqual(['Nexow'])
  })

  it('highlights the stored preset', async () => {
    const wrapper = await mount({ preset: 'terminal', snapshot: null })
    expect(pressedLabels(wrapper)).toEqual(['Terminal'])
  })

  it('falls back to the default preset when the stored id is not a real preset', async () => {
    const wrapper = await mount({ preset: 'a-preset-that-was-deleted', snapshot: null })
    expect(pressedLabels(wrapper)).toEqual(['Nexow'])
  })

  it('highlights no preset once a bare snapshot is in play', async () => {
    const snapshot = canonicalLook(applyPreset('solarized'))
    const wrapper = await mount({ preset: null, snapshot })
    expect(pressedLabels(wrapper)).toEqual([])
  })

  it('writes both the preset id and its resolved snapshot when a preset is picked', async () => {
    const wrapper = await mount({ preset: null, snapshot: null })
    await showAll(wrapper)
    const button = wrapper.find('button[aria-label="Solarized"]')
    expect(button.exists()).toBe(true)
    await button.trigger('click')

    const selection = lastSelection(wrapper)
    expect(selection.preset).toBe('solarized')
    // The snapshot is not decoration: it is what a visitor actually renders, so
    // it has to BE the preset, canonicalized.
    expect(selection.snapshot).toBeTruthy()
    expect(sameLook(selection.snapshot!, canonicalLook(applyPreset('solarized')))).toBe(true)
  })
})

describe('AccountProfileThemePicker — the user\'s own themes', () => {
  it('hides the section entirely when the user has saved no themes', async () => {
    const wrapper = await mount({ preset: null, snapshot: null })
    expect(wrapper.text()).not.toContain('My themes')
  })

  it('lists saved themes under their own heading', async () => {
    useAppearance().userThemes.value = [theme('t1', 'Midnight Ops', 'terminal')]
    const wrapper = await mount({ preset: null, snapshot: null })
    expect(wrapper.text()).toContain('My themes')
    expect(wrapper.text()).toContain('Midnight Ops')
  })

  it('freezes a picked user theme as a snapshot with no preset id', async () => {
    const saved = theme('t1', 'Midnight Ops', 'terminal')
    useAppearance().userThemes.value = [saved]
    const wrapper = await mount({ preset: null, snapshot: null })

    const button = wrapper.find('button[aria-label="Midnight Ops"]')
    await button.trigger('click')

    const selection = lastSelection(wrapper)
    // preset stays null: a user theme has no back-compat id to fall back to.
    expect(selection.preset).toBeNull()
    expect(sameLook(sanitizePrefs(selection.snapshot), saved.prefs)).toBe(true)
  })

  it('highlights the saved theme the stored snapshot still matches', async () => {
    const saved = theme('t1', 'Midnight Ops', 'terminal')
    useAppearance().userThemes.value = [saved, theme('t2', 'Sunbleached', 'solarized')]
    const wrapper = await mount({ preset: null, snapshot: canonicalLook(saved.prefs) })
    expect(pressedLabels(wrapper)).toEqual(['Midnight Ops'])
  })

  it('highlights nothing when the frozen snapshot no longer matches the edited theme', async () => {
    // The profile kept the Terminal look; the theme it came from has since been
    // edited into something else. The profile must NOT claim to be that theme.
    useAppearance().userThemes.value = [theme('t1', 'Midnight Ops', 'solarized')]
    const wrapper = await mount({ preset: null, snapshot: canonicalLook(applyPreset('terminal')) })
    expect(pressedLabels(wrapper)).toEqual([])
  })

  it('locks a saved theme that needs a plan the account lacks — nothing is written', async () => {
    // A profile override renders UNGATED for every visitor, so a paid look saved
    // on a higher plan (or installed, or kept through a lapse) can't ride through.
    const paid = theme('t1', 'Neon Dreams', 'aurora')
    useAppearance().userThemes.value = [paid]
    const wrapper = await mount({ preset: null, snapshot: null })
    expect(wrapper.find('button[aria-label^="Unlock with"]').exists()).toBe(true)
    await wrapper.find('button[aria-label="Neon Dreams"]').trigger('click')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  it('highlights a preset rather than a user theme when a preset id is stored', async () => {
    // Same look, two sources — the explicit preset id wins the highlight.
    useAppearance().userThemes.value = [theme('t1', 'Clone', 'terminal')]
    const wrapper = await mount({ preset: 'terminal', snapshot: canonicalLook(applyPreset('terminal')) })
    expect(pressedLabels(wrapper)).toEqual(['Terminal'])
  })
})
