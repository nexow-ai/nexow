// Guards the BYOK key-routing invariant: the browser-direct transport flag is a
// per-venue OPT-IN. With no flag set, every venue must route through the Nitro
// proxy (connectorDirectEnabled === false) so a bearer token / API secret never
// leaves the browser for a third-party host unless the user explicitly enabled it.
// Runs in the default `nuxt` environment so `import.meta.client` is true and
// localStorage (happy-dom) is available.
import { describe, it, expect, beforeEach } from 'vitest'
import { connectorDirectEnabled, DIRECT_FLAG_KEYS, type DirectFlagKey } from '~/utils/providers'

const VENUES = Object.values(DIRECT_FLAG_KEYS) as DirectFlagKey[]

describe('connectorDirectEnabled', () => {
  beforeEach(() => {
    for (const v of VENUES) localStorage.removeItem(`nexow:${v}-direct`)
  })

  it('defaults to off (routes through the proxy) for every venue when no flag is set', () => {
    for (const v of VENUES) expect(connectorDirectEnabled(v)).toBe(false)
  })

  it('is on only for the venue whose flag is set to "1"', () => {
    localStorage.setItem('nexow:oanda-direct', '1')
    expect(connectorDirectEnabled('oanda')).toBe(true)
    // Setting one venue's flag must not enable the others.
    for (const v of VENUES.filter((x) => x !== 'oanda')) {
      expect(connectorDirectEnabled(v)).toBe(false)
    }
  })

  it('treats any value other than "1" as off', () => {
    localStorage.setItem('nexow:alpaca-direct', 'true')
    expect(connectorDirectEnabled('alpaca')).toBe(false)
  })
})
