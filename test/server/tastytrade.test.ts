// @vitest-environment node
//
// Unit tests for the server-only tastytrade session helpers in
// server/utils/tastytrade.ts: the hashed session-cache key (which must never
// expose the login or password) and the environment → host map (cert vs
// production is the venue's classic credential trap). Session minting itself
// needs the network and is not exercised here.

import { describe, it, expect } from 'vitest'
import { tastytradeSessionCacheKey, TASTYTRADE_HOSTS, TASTYTRADE_USER_AGENT } from '~~/server/utils/tastytrade'

describe('tastytradeSessionCacheKey', () => {
  it('is a hex hash that never contains the raw login or password', () => {
    const key = tastytradeSessionCacheKey('https://api.tastyworks.com', 'alice@example.com', 'hunter2')
    expect(key).toMatch(/^[0-9a-f]{64}$/)
    expect(key).not.toMatch(/alice|hunter2/)
  })

  it('differs per host, login and password (cert ≠ production)', () => {
    const base = tastytradeSessionCacheKey('h', 'l', 'p')
    expect(tastytradeSessionCacheKey('h2', 'l', 'p')).not.toBe(base)
    expect(tastytradeSessionCacheKey('h', 'l2', 'p')).not.toBe(base)
    expect(tastytradeSessionCacheKey('h', 'l', 'p2')).not.toBe(base)
  })
})

describe('TASTYTRADE_HOSTS', () => {
  it('maps practice to the cert host and live to production', () => {
    expect(TASTYTRADE_HOSTS.practice).toBe('https://api.cert.tastyworks.com')
    expect(TASTYTRADE_HOSTS.live).toBe('https://api.tastyworks.com')
  })
})

describe('TASTYTRADE_USER_AGENT', () => {
  it('is set — tastytrade rejects requests without a User-Agent', () => {
    expect(TASTYTRADE_USER_AGENT.length).toBeGreaterThan(0)
  })
})
