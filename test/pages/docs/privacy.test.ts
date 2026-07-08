import { mountSuspended } from '@nuxt/test-utils/runtime'
import { describe, expect, it } from 'vitest'
import PrivacyPage from '~/pages/docs/privacy.vue'

describe('docs/privacy page', () => {
  it('renders the privacy policy heading and docs/app links', async () => {
    const wrapper = await mountSuspended(PrivacyPage)
    const text = wrapper.text()

    expect(text).toContain('Privacy policy')
    expect(wrapper.find('a[href="/docs"]').exists()).toBe(true)
    expect(wrapper.find('a[href="/"]').exists()).toBe(true)
    expect(text).toContain('Open app')
    expect(text).toMatch(/local-first/i)
    expect(text).toMatch(/nexow-cookie-consent/i)
  })
})
