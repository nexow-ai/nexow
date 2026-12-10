import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ReleaseBanner from '~/components/shell/ReleaseBanner.vue'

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
    expect(document.body.textContent).toContain('Raise Node heap limit')
    expect(document.body.querySelector('a[href="/docs/changelog"]')).not.toBeNull()
  })

  // The ambient loops run through a short intro after the banner appears, then hold
  // (CSS pauses them unless hovered or focused) — the attribute is what the CSS keys on.
  it('marks an intro when it appears and drops it after a few seconds', async () => {
    vi.useFakeTimers()
    try {
      banner.visible.value = true
      await mountSuspended(ReleaseBanner)
      const aside = () => document.body.querySelector('.release-banner')
      expect(aside()?.hasAttribute('data-intro')).toBe(true)
      await vi.advanceTimersByTimeAsync(6500)
      expect(aside()?.hasAttribute('data-intro')).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('calls dismiss when closed', async () => {
    banner.visible.value = true
    banner.dismiss.mockClear()
    await mountSuspended(ReleaseBanner)
    await closeButton()?.click()
    expect(banner.dismiss).toHaveBeenCalled()
  })
})
