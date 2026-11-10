import { beforeEach, describe, expect, it } from 'vitest'
import { adoptDeviceKey, deviceKey, resetDeviceKeyCache } from '~/devices/deviceIdentity'

// The apps host has its own storage, so without this every install would warn the account
// about a "new device" that is the one they're holding.
const STORAGE = 'nexow-sync-device'

beforeEach(() => {
  localStorage.removeItem(STORAGE)
  resetDeviceKeyCache()
})

describe('adoptDeviceKey', () => {
  it('takes on the key this browser has on the other host', () => {
    adoptDeviceKey('device-key-1234')
    expect(deviceKey()).toBe('device-key-1234')
  })

  it('keeps a key this host already has, because replacing it would orphan its row', () => {
    localStorage.setItem(STORAGE, 'existing-key-999')
    adoptDeviceKey('device-key-1234')
    expect(deviceKey()).toBe('existing-key-999')
  })

  it.each([null, undefined, '', 'short', '"><script>', 42])('ignores the malformed key %j and mints its own', (value) => {
    adoptDeviceKey(value)
    expect(deviceKey()).not.toBe(value)
    expect(deviceKey()).toMatch(/^[0-9a-f-]{36}$/)
  })
})
