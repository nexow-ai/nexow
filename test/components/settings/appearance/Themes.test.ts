import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import Themes from '~/components/settings/appearance/Themes.vue'

// The saved-theme lifecycle (apply / dirty / save / revert / rename / duplicate /
// delete) is covered at the composable level in
// test/composables/useAppearanceThemes.test.ts. Here we cover the wiring: the
// manager lists the built-in presets and exposes the create affordance, and the
// "New theme" action opens the naming dialog. Mirrors ThemeImportExport.test.ts.
describe('SettingsAppearanceThemes', () => {
  it('renders the built-in presets and a New theme action', async () => {
    const wrapper = await mountSuspended(Themes)
    const text = wrapper.text()
    expect(text).toContain('Nexow')
    expect(text).toContain('Terminal')
    expect(text).toContain('New theme')
  })

  it('opens the naming dialog when New theme is clicked', async () => {
    const wrapper = await mountSuspended(Themes)
    const newBtn = wrapper.findAll('button').find(b => b.text().includes('New theme'))
    expect(newBtn).toBeTruthy()
    await newBtn!.trigger('click')
    // UiModal teleports its body to <body>; the name field carries the placeholder.
    const input = document.body.querySelector('input[placeholder="Theme name"]')
    expect(input).toBeTruthy()
  })
})
