// @vitest-environment node
//
// When to say "something new signed in to your account".
//
// The two ways a security alert fails are both here: crying wolf (announcing your
// own sign-in, or re-announcing the same device every boot / once per device you
// own) and staying quiet when it matters. The watermark is what separates them, so
// its monotonicity and its first-run seeding are the real subjects.

import { describe, it, expect } from 'vitest'
import { decideNewDeviceAlerts, describeDevice } from '~/devices/newDeviceAlert'
import { platformLabel } from '~/devices/userAgent'
import type { DeviceRecord } from '~/devices/deviceContract'

const T = (iso: string) => Date.parse(iso)
const NOW = T('2026-07-29T12:00:00.000Z')

function device(key: string, firstSeen: string, extra: Partial<DeviceRecord> = {}): DeviceRecord {
  return {
    id: `d-${key}`,
    deviceKey: key,
    platform: 'macos',
    deviceType: 'desktop',
    osVersion: null,
    browser: 'Safari',
    browserVersion: '18.2',
    userAgent: null,
    ip: '203.0.113.9',
    city: 'Barcelona',
    region: null,
    country: 'Spain',
    countryCode: 'ES',
    latitude: null,
    longitude: null,
    timezone: null,
    org: null,
    firstSeenAt: firstSeen,
    lastSeenAt: firstSeen,
    lastLoginAt: firstSeen,
    loginCount: 1,
    revokedAt: null,
    revokedReason: null,
    ...extra
  } as DeviceRecord
}

const MINE = device('mine', '2026-07-01T09:00:00.000Z')
const OLD = device('old', '2026-07-10T09:00:00.000Z')
const NEW = device('new', '2026-07-29T11:59:00.000Z', { browser: 'Chrome', platform: 'android', city: 'Lagos', country: 'Nigeria', ip: '198.51.100.7' })

describe('decideNewDeviceAlerts', () => {
  it('announces nothing on first run and seeds the watermark ahead of every known device', () => {
    // Shipping the feature must not fire an alarming burst about devices the user
    // has been using for months.
    const out = decideNewDeviceAlerts([MINE, OLD, NEW], null, 'mine', NOW)
    expect(out.announce).toEqual([])
    expect(out.nextWatermark).toBeGreaterThanOrEqual(T(NEW.firstSeenAt))
  })

  it('seeds above the newest device even if the browser clock is behind the database', () => {
    const future = device('future', '2026-08-01T00:00:00.000Z')
    const out = decideNewDeviceAlerts([future], null, 'mine', NOW)
    // Otherwise the next pass would see it as "new" and announce a device that
    // was already there.
    expect(out.nextWatermark).toBe(T(future.firstSeenAt))
  })

  it('announces a device first seen after the watermark', () => {
    const out = decideNewDeviceAlerts([MINE, OLD, NEW], T('2026-07-20T00:00:00.000Z'), 'mine', NOW)
    expect(out.announce.map((d) => d.deviceKey)).toEqual(['new'])
    expect(out.nextWatermark).toBe(T(NEW.firstSeenAt))
  })

  it('never announces the device you are sitting at', () => {
    // Telling someone their own sign-in is new is noise that trains them to ignore
    // the real one.
    const out = decideNewDeviceAlerts([NEW], T('2026-07-20T00:00:00.000Z'), 'new', NOW)
    expect(out.announce).toEqual([])
  })

  it('does not repeat itself once the watermark has advanced', () => {
    const first = decideNewDeviceAlerts([MINE, NEW], T('2026-07-20T00:00:00.000Z'), 'mine', NOW)
    expect(first.announce).toHaveLength(1)
    const second = decideNewDeviceAlerts([MINE, NEW], first.nextWatermark, 'mine', NOW)
    expect(second.announce).toEqual([])
    expect(second.nextWatermark).toBe(first.nextWatermark)
  })

  it('never rewinds the watermark', () => {
    // A row arriving late (realtime lag, a slow catch-up read) must not re-open
    // everything newer than it.
    const out = decideNewDeviceAlerts([OLD], T('2026-07-25T00:00:00.000Z'), 'mine', NOW)
    expect(out.announce).toEqual([])
    expect(out.nextWatermark).toBe(T('2026-07-25T00:00:00.000Z'))
  })

  it('announces a backlog oldest-first', () => {
    // The catch-up path: several sign-ins happened while every device was closed.
    const a = device('a', '2026-07-26T00:00:00.000Z')
    const b = device('b', '2026-07-27T00:00:00.000Z')
    const c = device('c', '2026-07-28T00:00:00.000Z')
    const out = decideNewDeviceAlerts([c, a, b], T('2026-07-25T00:00:00.000Z'), 'mine', NOW)
    expect(out.announce.map((d) => d.deviceKey)).toEqual(['a', 'b', 'c'])
    expect(out.nextWatermark).toBe(T(c.firstSeenAt))
  })

  it('tolerates an unparseable timestamp instead of announcing on it', () => {
    const broken = device('broken', 'not-a-date')
    const out = decideNewDeviceAlerts([broken], T('2026-07-20T00:00:00.000Z'), 'mine', NOW)
    expect(out.announce).toEqual([])
  })
})

describe('describeDevice', () => {
  it('leads with what and where', () => {
    expect(describeDevice(NEW, platformLabel)).toBe('Chrome · Android · Lagos, Nigeria · 198.51.100.7')
  })

  it('drops the parts that are unknown rather than printing blanks', () => {
    const bare = device('bare', '2026-07-29T00:00:00.000Z', {
      browser: null,
      platform: 'unknown',
      city: null,
      region: null,
      country: null,
      countryCode: null,
      ip: null
    })
    expect(describeDevice(bare, platformLabel)).toBe('')
  })

  it('says nothing about location for a privacy-mode account', () => {
    // Privacy mode records no IP and no location — the notice must not imply it does.
    const priv = device('priv', '2026-07-29T00:00:00.000Z', {
      city: null,
      region: null,
      country: null,
      countryCode: null,
      ip: null
    })
    expect(describeDevice(priv, platformLabel)).toBe('Safari · macOS')
  })
})
