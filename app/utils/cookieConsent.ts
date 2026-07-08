export const COOKIE_CONSENT_KEY = 'nexow-cookie-consent'
export const COOKIE_CONSENT_EVENT = 'nexow:cookie-consent'

/** True once the user has accepted cookies on this browser (first-run gate). */
export function hasCookieConsent(): boolean {
  if (import.meta.server) return true
  try {
    return localStorage.getItem(COOKIE_CONSENT_KEY) === '1'
  }
  catch {
    return false
  }
}

export function acceptCookieConsent(): void {
  if (import.meta.server) return
  try {
    localStorage.setItem(COOKIE_CONSENT_KEY, '1')
  }
  catch { /* private mode / quota */ }
}
