import { afterEach, describe, expect, it, vi } from 'vitest'
import { acceptCookieConsent, COOKIE_CONSENT_KEY, hasCookieConsent } from '~/utils/cookieConsent'

describe('cookieConsent', () => {
  afterEach(() => {
    localStorage.clear()
  })

  it('requires acceptance on a fresh browser', () => {
    expect(hasCookieConsent()).toBe(false)
  })

  it('remembers acceptance in localStorage', () => {
    acceptCookieConsent()
    expect(localStorage.getItem(COOKIE_CONSENT_KEY)).toBe('1')
    expect(hasCookieConsent()).toBe(true)
  })

  it('treats unreadable storage as not accepted', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied')
    })
    expect(hasCookieConsent()).toBe(false)
  })
})
