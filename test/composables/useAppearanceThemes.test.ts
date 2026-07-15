// @vitest-environment nuxt
//
// Exercises the saved-theme lifecycle of useAppearance: applying a theme marks it
// as the one under edit, editing it surfaces "unsaved changes", and
// updateUserTheme / revertActiveTheme / renameUserTheme / duplicateUserTheme /
// deleteUserTheme behave. Mirrors useAppearanceApply.test.ts's setup (nuxt env +
// mocked useColorMode + a render-nothing harness) so it never mounts a Nuxt UI
// component — keeping it clear of the reka-ui dialog teardown noise.

import { describe, it, expect, beforeEach } from 'vitest'
import { reactive, defineComponent } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'

const colorModeState = reactive({ value: 'light', preference: 'system' })
mockNuxtImport('useColorMode', () => () => colorModeState)

import { useAppearance, __resetAppearanceApplyLayer } from '~/composables/settings/useAppearance'

let api: ReturnType<typeof useAppearance>
const Harness = defineComponent({
  setup() {
    api = useAppearance()
    return () => null
  }
})

describe('useAppearance saved-theme lifecycle', () => {
  beforeEach(async () => {
    __resetAppearanceApplyLayer()
    localStorage.clear()
    colorModeState.value = 'light'
    colorModeState.preference = 'system'
    await mountSuspended(Harness)
    // Normalise state — useState survives across mounts, so start each test clean.
    api.userThemes.value = []
    api.resetAll()
  })

  it('applying a saved theme marks it as the theme under edit, and clean', () => {
    const t = api.addUserTheme('Ocean', api.prefs.value)
    api.applyUserTheme(t.id)
    expect(api.editingThemeId.value).toBe(t.id)
    expect(api.editingTheme.value?.name).toBe('Ocean')
    expect(api.isEditingDirty.value).toBe(false)
  })

  it('editing the active theme surfaces unsaved changes; Save clears them and updates the snapshot', () => {
    const t = api.addUserTheme('Ocean', api.prefs.value)
    api.applyUserTheme(t.id)

    api.prefs.value.themes.light.accent = { type: 'palette', name: 'red' }
    expect(api.isEditingDirty.value).toBe(true)

    api.updateUserTheme(t.id, api.prefs.value)
    expect(api.isEditingDirty.value).toBe(false)
    expect(api.userThemes.value.find(x => x.id === t.id)?.prefs.themes.light.accent)
      .toEqual({ type: 'palette', name: 'red' })
  })

  it('revertActiveTheme discards unsaved edits, restoring the snapshot', () => {
    const t = api.addUserTheme('Ocean', api.prefs.value)
    api.applyUserTheme(t.id)

    api.prefs.value.themes.light.accent = { type: 'palette', name: 'red' }
    api.revertActiveTheme()

    expect(api.isEditingDirty.value).toBe(false)
    expect(api.prefs.value.themes.light.accent).toEqual({ type: 'palette', name: 'teal' })
  })

  it('touched() keeps the theme under edit even though it clears activePreset', () => {
    const t = api.addUserTheme('Ocean', api.prefs.value)
    api.applyUserTheme(t.id)

    api.touched()
    expect(api.prefs.value.activePreset).toBeNull()
    expect(api.editingThemeId.value).toBe(t.id)
    expect(api.isEditingDirty.value).toBe(false) // no look change, just an edit flag
  })

  it('renameUserTheme renames in place, keeping the id', () => {
    const t = api.addUserTheme('Ocean', api.prefs.value)
    api.renameUserTheme(t.id, 'Deep Sea')
    const found = api.userThemes.value.find(x => x.id === t.id)
    expect(found?.name).toBe('Deep Sea')
  })

  it('duplicateUserTheme copies the look under a fresh id', () => {
    const t = api.addUserTheme('Ocean', api.prefs.value)
    const dup = api.duplicateUserTheme(t.id, 'Ocean copy')
    expect(dup).not.toBeNull()
    expect(dup!.id).not.toBe(t.id)
    expect(dup!.name).toBe('Ocean copy')
    expect(api.userThemes.value).toHaveLength(2)
    expect(dup!.prefs.themes.light.accent).toEqual(t.prefs.themes.light.accent)
  })

  it('deleteUserTheme clears the editing association when the edited theme is removed', () => {
    const t = api.addUserTheme('Ocean', api.prefs.value)
    api.applyUserTheme(t.id)
    api.deleteUserTheme(t.id)
    expect(api.editingThemeId.value).toBeNull()
    expect(api.isEditingDirty.value).toBe(false)
    expect(api.userThemes.value).toHaveLength(0)
  })
})
