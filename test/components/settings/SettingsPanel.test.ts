import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import SettingsPanel from '~/components/settings/SettingsPanel.vue'
import { useSettings } from '~/composables/settings/useSettings'

// The tab bodies have their own suites; stub them so this suite covers the
// panel's header, tab bar and open/close chrome.
const stubs = {
  SettingsGeneral: true,
  SettingsAppearance: true,
  UiConfirmModal: true
}

describe('SettingsPanel', () => {
  it('renders the settings header and all three tabs', async () => {
    const wrapper = await mountSuspended(SettingsPanel, { global: { stubs } })
    expect(wrapper.text()).toContain('Settings')
    for (const label of ['General', 'Appearance', 'Shortcuts']) {
      expect(wrapper.find(`button[aria-label="${label}"]`).exists()).toBe(true)
    }
  })

  it('keeps the general and appearance bodies mounted (v-show tabs)', async () => {
    const wrapper = await mountSuspended(SettingsPanel, { global: { stubs } })
    expect(wrapper.findComponent({ name: 'SettingsGeneral' }).exists()).toBe(true)
    expect(wrapper.findComponent({ name: 'SettingsAppearance' }).exists()).toBe(true)
  })

  it('the close button collapses the panel', async () => {
    const { settingsOpen } = useSettings()
    settingsOpen.value = true
    const wrapper = await mountSuspended(SettingsPanel, { global: { stubs } })
    await wrapper.find('button[aria-label="Close settings"]').trigger('click')
    expect(settingsOpen.value).toBe(false)
  })
})
