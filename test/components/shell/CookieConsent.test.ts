// First-run cookie consent rendered by the app (app/components/shell/CookieConsent.vue).
//
// The regression: with the boot splash out of the build, nothing asked for consent,
// and the auth wall holds its sign-in modal until consent exists — a fresh browser
// sat on an empty wall with no way to sign in. The card must appear when consent is
// missing, store it on Accept, and fire the event the wall is waiting for.

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import CookieConsent from '~/components/shell/CookieConsent.vue'
import { COOKIE_CONSENT_EVENT, COOKIE_CONSENT_KEY } from '~/utils/cookieConsent'

describe('CookieConsent', () => {
  beforeEach(() => {
    localStorage.removeItem(COOKIE_CONSENT_KEY)
  })
  afterEach(() => {
    document.getElementById('nexow-cookie-consent')?.remove()
  })

  it('asks for consent, stores it on Accept and fires the event the auth wall waits on', async () => {
    let fired = 0
    const onConsent = () => fired++
    window.addEventListener(COOKIE_CONSENT_EVENT, onConsent)
    try {
      const wrapper = await mountSuspended(CookieConsent)
      const dialog = wrapper.find('[role="dialog"]')
      expect(dialog.exists()).toBe(true)
      expect(dialog.attributes('aria-modal')).toBe('true')
      expect(wrapper.find('a[href="/docs/privacy"]').exists()).toBe(true)

      await wrapper.find('button').trigger('click')

      expect(localStorage.getItem(COOKIE_CONSENT_KEY)).toBe('1')
      expect(fired).toBe(1)
      expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
    } finally {
      window.removeEventListener(COOKIE_CONSENT_EVENT, onConsent)
    }
  })

  it('stays hidden once consent was given', async () => {
    localStorage.setItem(COOKIE_CONSENT_KEY, '1')
    const wrapper = await mountSuspended(CookieConsent)
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
  })

  it('stands down when the boot splash renders its own consent card', async () => {
    const splashCard = document.createElement('div')
    splashCard.id = 'nexow-cookie-consent'
    document.body.appendChild(splashCard)
    const wrapper = await mountSuspended(CookieConsent)
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
  })
})
