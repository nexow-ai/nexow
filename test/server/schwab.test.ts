// @vitest-environment node
//
// Unit tests for the server-only Charles Schwab OAuth helpers in
// server/utils/schwab.ts: the Basic authorization header for the token
// exchange and the hashed token-cache key (which must never expose raw
// credential material). The mint itself needs the network and is not
// exercised here.

import { describe, it, expect } from 'vitest'
import { schwabBasicAuth, schwabTokenCacheKey, SCHWAB_API_HOST, SCHWAB_TOKEN_URL } from '~~/server/utils/schwab'

describe('schwabBasicAuth', () => {
  it('base64-encodes key:secret with the Basic prefix', () => {
    expect(schwabBasicAuth('mykey', 'mysecret')).toBe(`Basic ${Buffer.from('mykey:mysecret').toString('base64')}`)
  })
})

describe('schwabTokenCacheKey', () => {
  it('is a hex hash that never contains the raw refresh token', () => {
    const key = schwabTokenCacheKey('app-key', 'refresh-token-material')
    expect(key).toMatch(/^[0-9a-f]{64}$/)
    expect(key).not.toMatch(/refresh-token-material|app-key/)
  })

  it('differs per app key and per refresh token', () => {
    const base = schwabTokenCacheKey('k', 'r')
    expect(schwabTokenCacheKey('k2', 'r')).not.toBe(base)
    expect(schwabTokenCacheKey('k', 'r2')).not.toBe(base)
  })
})

describe('hosts', () => {
  it('mints tokens and serves the API from api.schwabapi.com', () => {
    expect(SCHWAB_API_HOST).toBe('https://api.schwabapi.com')
    expect(SCHWAB_TOKEN_URL).toBe('https://api.schwabapi.com/v1/oauth/token')
  })
})
