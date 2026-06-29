import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import SettingsAbout from '~/components/settings/SettingsAbout.vue'

describe('SettingsAbout', () => {
  it('renders the app version from runtime config', async () => {
    const wrapper = await mountSuspended(SettingsAbout)
    expect(wrapper.text()).toMatch(/v\d+\.\d+\.\d+/)
  })
})
