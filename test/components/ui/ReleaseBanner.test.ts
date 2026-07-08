import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { describe, expect, it } from 'vitest'
import ReleaseBanner from '~/components/ui/ReleaseBanner.vue'

const banner = {
  visible: ref(true),
  notes: ref({
    version: '0.4.0-dev.5',
    features: [{ key: 'bots', icon: 'i-lucide-bot' }]
  }),
  dismiss: vi.fn(() => { banner.visible.value = false }),
  appVersion: '0.4.0-dev.5'
}

mockNuxtImport('useReleaseBanner', () => () => banner)

describe('ReleaseBanner', () => {
  it('renders release highlights with a changelog link', async () => {
    banner.visible.value = true
    banner.dismiss.mockClear()
    const wrapper = await mountSuspended(ReleaseBanner)
    expect(wrapper.find('.release-banner').exists()).toBe(true)
    expect(wrapper.text()).toContain('0.4.0-dev.5')
    expect(wrapper.find('a[href="/docs/changelog"]').exists()).toBe(true)
  })

  it('calls dismiss when closed', async () => {
    banner.visible.value = true
    banner.dismiss.mockClear()
    const wrapper = await mountSuspended(ReleaseBanner)
    await wrapper.get('button[aria-label="Got it"]').trigger('click')
    expect(banner.dismiss).toHaveBeenCalled()
  })
})
