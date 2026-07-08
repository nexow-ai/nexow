import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { describe, expect, it } from 'vitest'
import ReleaseBanner from '~/components/ui/ReleaseBanner.vue'

const dismissedVersion = ref<string | null>(null)

mockNuxtImport('useRuntimeConfig', () => () => ({
  public: { appVersion: '0.4.0-dev.5' }
}))

mockNuxtImport('usePersistedNullableStringState', () => () => dismissedVersion)

describe('ReleaseBanner', () => {
  it('renders when the current version has notes and was not dismissed', async () => {
    dismissedVersion.value = null
    const wrapper = await mountSuspended(ReleaseBanner)
    expect(wrapper.find('.release-banner').exists()).toBe(true)
    expect(wrapper.text()).toContain('0.4.0-dev.5')
    expect(wrapper.find('a[href="/docs/changelog"]').exists()).toBe(true)
  })

  it('hides after dismiss', async () => {
    dismissedVersion.value = null
    const wrapper = await mountSuspended(ReleaseBanner)
    await wrapper.get('button[aria-label="Got it"]').trigger('click')
    expect(dismissedVersion.value).toBe('0.4.0-dev.5')
    expect(wrapper.find('.release-banner').exists()).toBe(false)
  })
})
