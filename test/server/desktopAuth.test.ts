// @vitest-environment node
//
// server/utils/desktopAuth.ts — the desktop app's sign-in return. The route only ever
// redirects to the app's loopback server on 127.0.0.1, and only with a well-formed
// port, state and code (or error).

import { describe, expect, it } from 'vitest'
import { desktopAuthRedirect } from '../../server/utils/desktopAuth'

const STATE = 'abcdefghijklmnopqrstuvwx_-0123456789'

function target(query: Record<string, unknown>): URL | null {
  const url = desktopAuthRedirect(query)
  return url ? new URL(url) : null
}

describe('desktopAuthRedirect', () => {
  it('hands the code to the loopback server', () => {
    const url = target({ port: '53682', state: STATE, next: '/community', code: '0b1c-2d3e' })
    expect(url?.origin).toBe('http://127.0.0.1:53682')
    expect(url?.pathname).toBe('/callback')
    expect(url?.searchParams.get('code')).toBe('0b1c-2d3e')
    expect(url?.searchParams.get('state')).toBe(STATE)
    expect(url?.searchParams.get('next')).toBe('/community')
  })

  it('passes a provider error on, trimmed', () => {
    const url = target({
      port: '53682',
      state: STATE,
      error: 'access_denied',
      error_description: 'x'.repeat(2000)
    })
    expect(url?.searchParams.get('error')).toBe('access_denied')
    expect(url?.searchParams.get('error_description')).toHaveLength(500)
    expect(url?.searchParams.has('code')).toBe(false)
  })

  it('returns to the root for a missing or off-site next', () => {
    for (const next of [undefined, '', 'https://evil.example', '//evil.example', '/\\evil.example', '/a b']) {
      expect(target({ port: '53682', state: STATE, code: 'c', next })?.searchParams.get('next')).toBe('/')
    }
  })

  it('refuses a bad port', () => {
    for (const port of [undefined, '', '80', '1023', '65536', '5368a', '-1', ['53682', '1']]) {
      expect(desktopAuthRedirect({ port, state: STATE, code: 'c' })).toBeNull()
    }
  })

  it('refuses a missing, short or odd state', () => {
    for (const state of [undefined, 'short', `${STATE}!`, 'a'.repeat(129)]) {
      expect(desktopAuthRedirect({ port: '53682', state, code: 'c' })).toBeNull()
    }
  })

  it('refuses a link with neither a code nor an error, or a malformed code', () => {
    expect(desktopAuthRedirect({ port: '53682', state: STATE })).toBeNull()
    expect(desktopAuthRedirect({ port: '53682', state: STATE, code: 'a b' })).toBeNull()
  })
})
