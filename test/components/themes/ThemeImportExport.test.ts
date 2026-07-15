import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ThemeImportExport from '~/components/themes/ThemeImportExport.vue'

// The JSON validate/repair logic (importAppearance / countInvalid) is covered at
// the util level in test/utils/appearance.test.ts; here we cover the wiring: the
// trigger opens the modal and seeds it with the current look as canonical JSON.
describe('ThemesThemeImportExport', () => {
  it('renders the import/export trigger button', async () => {
    const wrapper = await mountSuspended(ThemeImportExport)
    expect(wrapper.find('button[aria-label="Import / export theme"]').exists()).toBe(true)
  })

  it('opens the modal seeded with the current theme as JSON', async () => {
    const wrapper = await mountSuspended(ThemeImportExport)
    await wrapper.find('button[aria-label="Import / export theme"]').trigger('click')
    // UModal teleports its body to <body>; the textarea holds the exported prefs.
    const textarea = document.body.querySelector('textarea')
    expect(textarea).toBeTruthy()
    expect(textarea!.value).toContain('"themes"')
    // Canonical export: mode/activePreset are per-device state, not theme data.
    expect(JSON.parse(textarea!.value).mode).toBe('system')
  })
})
