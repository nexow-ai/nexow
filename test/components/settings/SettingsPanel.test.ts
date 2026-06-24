import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import SettingsPanel from '~/components/settings/SettingsPanel.vue'
import { useSettings } from '~/composables/useSettings'

// The tab bodies have their own suites; stub them so this suite covers the
// panel's header, tab bar and open/close chrome.
const stubs = {
  SettingsGeneralSettings: true,
  SettingsAppearanceSettings: true,
  UiConfirmModal: true
}

describe('SettingsPanel', () => {
  it('renders the settings header and all three tabs', async () => {
    const wrapper = await mountSuspended(SettingsPanel, { global: { stubs } })
    expect(wrapper.text()).toContain('Settings')
    expect(wrapper.text()).toContain('General')
    expect(wrapper.text()).toContain('Appearance')
    expect(wrapper.text()).toContain('Shortcuts')
  })

  it('keeps the general and appearance bodies mounted (v-show tabs)', async () => {
    const wrapper = await mountSuspended(SettingsPanel, { global: { stubs } })
    expect(wrapper.findComponent({ name: 'SettingsGeneralSettings' }).exists()).toBe(true)
    expect(wrapper.findComponent({ name: 'SettingsAppearanceSettings' }).exists()).toBe(true)
  })

  it('the close button collapses the panel', async () => {
    const { settingsOpen } = useSettings()
    settingsOpen.value = true
    const wrapper = await mountSuspended(SettingsPanel, { global: { stubs } })
    await wrapper.find('button[aria-label="Close settings"]').trigger('click')
    expect(settingsOpen.value).toBe(false)
  })
})
