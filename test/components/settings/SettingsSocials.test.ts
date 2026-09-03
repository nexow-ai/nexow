import { describe, expect, it } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import SettingsSocials from '~/components/settings/SettingsSocials.vue'
import { NEXOW_SOCIALS } from '~/utils/socials'

describe('SettingsSocials', () => {
  it('links every official profile in a new tab', async () => {
    const wrapper = await mountSuspended(SettingsSocials)
    for (const social of NEXOW_SOCIALS) {
      const link = wrapper.find(`a[href="${social.href}"]`)
      expect(link.exists(), social.label).toBe(true)
      expect(link.attributes('target')).toBe('_blank')
      expect(link.attributes('rel')).toContain('noopener')
      expect(link.attributes('aria-label')).toBe(social.label)
    }
  })
})
