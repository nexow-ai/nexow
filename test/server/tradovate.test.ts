// @vitest-environment node
//
// Unit tests for the server-only Tradovate helpers in
// server/utils/tradovate.ts: the derived deviceId (stable, UUID-shaped, unique
// per credential — the property the new-device / penalty accounting depends
// on), the credential-hash token cache key, and the host map. Token minting
// itself needs the network and is not exercised here.

import { describe, it, expect } from 'vitest'
import { tradovateDeviceId, tradovateTokenCacheKey, TRADOVATE_HOSTS } from '~~/server/utils/tradovate'

describe('tradovateDeviceId', () => {
  it('is deterministic — same credential, same device, forever', () => {
    expect(tradovateDeviceId('alice', '1234')).toBe(tradovateDeviceId('alice', '1234'))
  })

  it('is UUID-shaped (Tradovate expects a device-uuid-style id)', () => {
    expect(tradovateDeviceId('alice', '1234')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
  })

  it('differs per user and per cid', () => {
    const a = tradovateDeviceId('alice', '1234')
    expect(tradovateDeviceId('bob', '1234')).not.toBe(a)
    expect(tradovateDeviceId('alice', '5678')).not.toBe(a)
  })

  it('never contains the raw credential', () => {
    expect(tradovateDeviceId('alice', '1234')).not.toMatch(/alice|1234/)
  })
})

describe('tradovateTokenCacheKey', () => {
  it('is a hex hash that never contains raw credential material', () => {
    const key = tradovateTokenCacheKey('https://demo.tradovateapi.com', 'alice', 'hunter2', '1234', 'sec-ret')
    expect(key).toMatch(/^[0-9a-f]{64}$/)
    expect(key).not.toMatch(/alice|hunter2|sec-ret/)
  })

  it('differs when any credential component differs', () => {
    const base = tradovateTokenCacheKey('h', 'a', 'p', 'c', 's')
    expect(tradovateTokenCacheKey('h2', 'a', 'p', 'c', 's')).not.toBe(base)
    expect(tradovateTokenCacheKey('h', 'a', 'p2', 'c', 's')).not.toBe(base)
    expect(tradovateTokenCacheKey('h', 'a', 'p', 'c', 's2')).not.toBe(base)
  })
})

describe('TRADOVATE_HOSTS', () => {
  it('maps practice to the demo host and live to the live host', () => {
    expect(TRADOVATE_HOSTS.practice).toBe('https://demo.tradovateapi.com')
    expect(TRADOVATE_HOSTS.live).toBe('https://live.tradovateapi.com')
  })
})
