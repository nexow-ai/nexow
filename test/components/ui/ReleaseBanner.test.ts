import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ReleaseBanner from '~/components/ui/ReleaseBanner.vue'

const banner = {
  visible: ref(true),
  highlights: ref(['build — raise Node heap limit for Cloudflare Nitro bundling']),
  dismiss: vi.fn(() => { banner.visible.value = false }),
  appVersion: '0.4.0-dev.5'
}

mockNuxtImport('useReleaseBanner', () => () => banner)

function closeButton() {
  return document.body.querySelector('.release-cta') as HTMLButtonElement | null
}

describe('ReleaseBanner', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('renders release highlights with a changelog link', async () => {
    banner.visible.value = true
    banner.dismiss.mockClear()
    await mountSuspended(ReleaseBanner)
    expect(document.body.querySelector('.release-banner')).not.toBeNull()
    expect(document.body.textContent).toContain('0.4.0-dev.5')
    expect(document.body.textContent).toContain('raise Node heap limit')
    expect(document.body.querySelector('a[href="/docs/changelog"]')).not.toBeNull()
  })

  it('calls dismiss when closed', async () => {
    banner.visible.value = true
    banner.dismiss.mockClear()
    await mountSuspended(ReleaseBanner)
    await closeButton()?.click()
    expect(banner.dismiss).toHaveBeenCalled()
  })
})
